// A sentence the caller did not hear is not recorded as said: one the voice could not speak leaves no
// delivery, and a barge-in or a hang-up adds one transcript line naming what was cut off.
import { describe, it, expect, vi } from 'vitest';

const runs: Array<{ sql: string; args: unknown[] }> = [];
const delivered: string[] = [];
const synthGate: { wait: Promise<void> | null } = { wait: null };
// This test is about talking over the agent, so the interruption switch is saved on.
const bargeRows = [{ key: 'voice.barge_in_enabled', value: 'true' }];

vi.mock('../../voice/smart-turn.js', () => ({ predictTurnComplete: async () => null, TURN_COMPLETE_THRESHOLD: 0.5, warmUpSmartTurn: async () => {} }));
vi.mock('../tts-bridge.js', () => ({
  synthesizeForTwilio: async (text: string) => {
    if (text.startsWith('Unspeakable')) return null;
    await synthGate.wait;
    return { pcm: new Float32Array(8000), sampleRate: 8000 };
  },
}));
vi.mock('../../db/connection.js', () => ({
  getDb: () => ({ prepare: (sql: string) => ({
    run: (...args: unknown[]) => { runs.push({ sql, args }); return {}; },
    all: () => (sql.includes('FROM config') ? bargeRows : []),
  }) }),
}));
vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return { createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }) };
});
vi.mock('../../voice/stt-service.js', () => ({
  ensureSttReady: async () => {},
  transcribeBuffer: vi.fn(),
  DEFAULT_STT_MODEL_KEY: 'moonshine-base',
  parseSttModelKey: (key: string) => ({ kind: key.startsWith('moonshine') ? 'moonshine' : 'whisper', size: 'base' }),
}));
vi.mock('../../config/platform.js', () => ({ getPrimaryAgentId: () => 'agent-1', getOwnerName: () => 'Owner', getPrimaryAgentName: () => 'the agent' }));
vi.mock('../auth.js', () => ({ getTwilioConfig: () => ({ voiceMaxMinutesPerCall: 30 }) }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {} }) }));
vi.mock('../../agent/v2/outbound.js', () => ({
  recordAtDoor: (o: { outcome: string }) => { delivered.push(o.outcome); return {}; }, recordedId: vi.fn(), recordHeld: vi.fn(),
}));
vi.mock('../../agent/access/read.js', () => ({ mayUseChannel: () => true }));

const { CallSession } = await import('../call-session.js');

const loud = Buffer.alloc(160, 0x00).toString('base64');   // μ-law 0x00 is a full-scale sample
const transcriptOf = (): string => String(runs.find((r) => r.sql.includes('UPDATE twilio_call_log'))?.args[2]);

function call(): InstanceType<typeof CallSession> {
  const s = new CallSession({
    callSid: 'CA1', streamSid: 'MZ1', direction: 'outbound',
    fromNumber: '+12025550119', toNumber: '+12025550121', send: () => {},
  });
  s.start();
  return s;
}

describe('an interrupted sentence is recorded as not heard', () => {
  it('a sentence no voice could speak is neither delivered nor in the transcript', async () => {
    delivered.length = 0; runs.length = 0;
    const s = call();
    expect(await s.queueAgentSay('Unspeakable words.')).toBe(false);
    s.end('completed');
    expect(delivered).toEqual([]);
    expect(transcriptOf()).not.toContain('Unspeakable');
  });

  it('a sentence that is spoken resolves true', async () => {
    delivered.length = 0; runs.length = 0;
    const s = call();
    expect(await s.queueAgentSay('Hello there.')).toBe(true);
    s.end('completed');
  });

  it('the caller speaking over queued audio adds one line naming what was not heard', async () => {
    delivered.length = 0; runs.length = 0;
    const s = call();
    await s.queueAgentSay('The first part is long.');
    await s.queueAgentSay('The second part never plays.');
    for (let i = 0; i < 10; i++) await s.frame(loud);   // the caller talks long enough to be speech
    s.end('completed');
    const lines = transcriptOf().split('\n');
    expect(lines.filter((l) => l.includes('not heard'))).toHaveLength(1);
    expect(lines.at(-1)).toContain('The second part never plays.');
  });

  // The voice of the mock speaks each sentence for one second.
  it.each([
    { at: 900, heard: false, title: 'cut off in its last sounds, already sent to the phone, is named as not heard' },
    { at: 1100, heard: true, title: 'played to its end before the caller spoke is heard' },
  ])('a sentence $title', async ({ at, heard }) => {
    vi.useFakeTimers();
    try {
      delivered.length = 0; runs.length = 0;
      const s = call();
      await s.queueAgentSay('Dinner is at seven.');
      await vi.advanceTimersByTimeAsync(at);
      for (let i = 0; i < 10; i++) await s.frame(loud);
      s.end('completed');
      expect(transcriptOf().includes('(not heard, the caller spoke over it: Dinner is at seven.)')).toBe(!heard);
    } finally { vi.useRealTimers(); }
  });

  it('a hang-up with audio still queued adds one line saying the caller hung up', async () => {
    delivered.length = 0; runs.length = 0;
    const s = call();
    await s.queueAgentSay('The first part is long.');
    await s.queueAgentSay('The second part never plays.');
    s.end('twilio_stop');
    const lines = transcriptOf().split('\n').filter((l) => l.includes('not heard'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('the caller hung up: The first part is long. The second part never plays.');
  });
});
