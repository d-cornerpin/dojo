// The hang-up after voice_call_end does not cut the goodbye off: its window starts again while the agent is
// speaking, and once more for a turn that has not said its words yet, never longer for a turn that stays silent.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../client.js', () => ({ endCall: vi.fn(async () => ({ ok: true })) }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/access/read.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), mayUseChannel: () => true }));
vi.mock('../../voice/stt-service.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), ensureSttReady: async () => {} }));
vi.mock('../../voice/smart-turn.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), warmUpSmartTurn: async () => {} }));
// Ten seconds of speech for any sentence.
vi.mock('../tts-bridge.js', () => ({ synthesizeForTwilio: async () => ({ pcm: new Float32Array(80_000), sampleRate: 8000 }) }));

const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
await scratchDojo('goodbye');
const { activeRuns } = await import('../../agent/shared-state.js');
const { CallSession, registerCallSession, endCallSession } = await import('../call-session.js');

/** A connected call whose greeting has played out. */
const call = async () => {
  const s = new CallSession({
    callSid: 'CA66', streamSid: 'MZ66', direction: 'inbound',
    fromNumber: '+12025550119', toNumber: '+12025550121', send: () => {},
  });
  registerCallSession(s);
  s.start();
  await vi.advanceTimersByTimeAsync(30_000);
  return s;
};

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] }); });
afterEach(() => {
  endCallSession('CA66', 'test-end');
  activeRuns.clear();
  vi.useRealTimers();
});

describe('the hang-up after the goodbye', () => {
  it('waits until the sentence being played is over', async () => {
    const s = await call();
    await s.queueAgentSay('Goodbye then, and talk soon.');
    s.requestSoftHangup('agent_ended');

    await vi.advanceTimersByTimeAsync(9_000);
    expect(s.isEnded()).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.isEnded()).toBe(true);
  });

  it('gives a turn still writing one window more, and no more than that', async () => {
    const s = await call();
    activeRuns.add(MAIN);
    s.requestSoftHangup('agent_ended');

    await vi.advanceTimersByTimeAsync(7_000);
    expect(s.isEnded()).toBe(false);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(s.isEnded()).toBe(true);
  });
});
