// The owner's Stop ends the reading aloud: the sentences still queued are not spoken, and the page is told to drop
// the sound it already has, also when the reply was written and sent in full before the press.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { WsEvent } from '@dojo/shared';

const bus = new Set<(e: WsEvent) => void>();
const emit = (e: WsEvent): void => { for (const h of [...bus]) h(e); };
let gate: Promise<void> | null = null;
const spoken: string[] = [];

vi.mock('../../gateway/ws.js', () => ({
  broadcast: (e: WsEvent) => emit(e),
  onBroadcast: (h: (e: WsEvent) => void) => { bus.add(h); return () => { bus.delete(h); }; },
  stampPersistedRow: (e: unknown) => e,
}));
vi.mock('../../agent/v2/loop.js', () => ({ runV2Turn: async () => {} }));
vi.mock('../../memory/served-ask.js', async (orig) => ({ ...(await orig<object>()), turnAnswersSpokenRequest: () => true }));
vi.mock('../tts-service.js', async (orig) => ({
  ...(await orig<typeof import('../tts-service.js')>()),
  loadPhonon: async () => ({}),
  async* synthesizeClauseStream(queue: AsyncIterable<string>, _v: string, _s: number, signal: AbortSignal) {
    for await (const c of queue) {
      await gate;
      if (signal.aborted) return;
      spoken.push(c);
      yield { text: c, pcm: new Float32Array(4), sampleRate: 24000 };
    }
  },
}));
vi.mock('../stt-service.js', async (orig) => ({ ...(await orig<object>()), ensureSttReady: async () => {} }));
vi.mock('../smart-turn.js', () => ({ predictTurnComplete: vi.fn(), TURN_COMPLETE_THRESHOLD: 0.5, warmUpSmartTurn: async () => {} }));

const box = await import('../../scheduler/__tests__/helpers/missed-runs-box.js');
const jwt = (await import('jsonwebtoken')).default;
const { getJwtSecret } = await import('../../config/loader.js');
const { verifyAndOpenVoiceSession, closeVoiceSession } = await import('../voice-ws.js');
const { stopByOwner } = await import('../../agent/runtime.js');

let sent: Array<Record<string, unknown>> = [];
const ws = { send: (d: unknown) => { if (typeof d === 'string') sent.push(JSON.parse(d)); }, close: () => {} };
const cuts = (): number => sent.filter((m) => m.type === 'voice:tts_end' && m.interrupted).length;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30));
const say = (content: string): void => emit({ type: 'chat:chunk', agentId: box.MAIN, messageId: 'm1', content, done: true });

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());
afterEach(() => { closeVoiceSession(ws as never); sent = []; spoken.length = 0; gate = null; });

const open = (): void => { verifyAndOpenVoiceSession(ws as never, jwt.sign({ userId: 'u1' }, getJwtSecret()), box.MAIN); };

describe("the owner's Stop silences the voice", () => {
  it('queued sentences are not spoken and the page is told to cut', async () => {
    let release = (): void => {};
    gate = new Promise<void>((r) => { release = r; });
    open();
    say('First sentence here. Second sentence here.');
    stopByOwner(box.MAIN);
    await vi.waitFor(() => expect(cuts()).toBe(1));
    release();
    await settle();
    expect(spoken).toEqual([]);
  });

  it('sound already sent for a finished reply is cut too', async () => {
    open();
    say('A long answer.');
    emit({ type: 'agent:status', agentId: box.MAIN, status: 'idle' } as WsEvent);
    await vi.waitFor(() => expect(sent.some((m) => m.type === 'voice:tts_end')).toBe(true));
    stopByOwner(box.MAIN);
    await vi.waitFor(() => expect(cuts()).toBe(1));
  });
});
