// The phone plays 20 ms of sound every 20 ms. Timers come late, so the call sends by the clock with a small lead:
// the phone never runs empty inside a sentence, and never holds much more than the lead.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../tts-bridge.js', () => ({
  synthesizeForTwilio: async (text: string) => ({ pcm: new Float32Array(text.startsWith('Long') ? 40_000 : 8000), sampleRate: 8000 }),
}));
vi.mock('../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ run: () => ({}), all: () => [] }) }) }));
vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return { createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }) };
});
vi.mock('../../voice/stt-service.js', () => ({ ensureSttReady: async () => {}, transcribeBuffer: vi.fn(), DEFAULT_STT_MODEL_KEY: 'moonshine-base' }));
vi.mock('../../config/platform.js', () => ({ getPrimaryAgentId: () => 'agent-1' }));
vi.mock('../auth.js', () => ({ getTwilioConfig: () => ({ voiceMaxMinutesPerCall: 30 }) }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: vi.fn() }));
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: vi.fn(), recordedId: vi.fn(), recordHeld: vi.fn() }));
vi.mock('../../agent/access/read.js', () => ({ mayUseChannel: () => true }));

const { CallSession } = await import('../call-session.js');

const LATE_MS = 5;
let sentAt: number[] = [];

const call = (): InstanceType<typeof CallSession> => {
  const s = new CallSession({
    callSid: 'CA1', streamSid: 'MZ1', direction: 'outbound', fromNumber: '+12025550119', toNumber: '+12025550121',
    send: (m) => { if (JSON.parse(m).event === 'media') sentAt.push(performance.now()); },
  });
  s.start();
  return s;
};
/** How far each frame was sent ahead of the moment the phone needed it, for sound that began with the first frame. */
const leads = (times: number[]): number[] => times.map((t, i) => times[0] + i * 20 - t);

beforeEach(() => {
  vi.useFakeTimers();
  const onTime = globalThis.setTimeout;
  vi.stubGlobal('setTimeout', (fn: () => void, ms = 0) => onTime(fn, ms + LATE_MS));
  sentAt = [];
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('a late timer never leaves the phone without sound', () => {
  it('five seconds of speech never run behind, and the phone never holds more than the lead', async () => {
    const s = call();
    await s.queueAgentSay('Long story.');
    await vi.advanceTimersByTimeAsync(6000);
    expect(sentAt).toHaveLength(250);
    expect(Math.min(...leads(sentAt).slice(1))).toBeGreaterThan(0);
    expect(Math.max(...leads(sentAt))).toBeLessThanOrEqual(200);
    s.end('completed');
  });

  it('a sentence after a silence starts at once, on a clock of its own', async () => {
    const s = call();
    await s.queueAgentSay('First.');
    await vi.advanceTimersByTimeAsync(4000);
    const before = sentAt.length;
    const now = performance.now();
    await s.queueAgentSay('Second.');
    expect(sentAt[before]).toBe(now);
    await vi.advanceTimersByTimeAsync(2000);
    const second = leads(sentAt.slice(before));
    expect(second).toHaveLength(50);
    expect(Math.min(...second.slice(1))).toBeGreaterThan(0);
    expect(Math.max(...second)).toBeLessThanOrEqual(200);
    s.end('completed');
  });
});
