import { it, expect, vi, afterEach } from 'vitest';
const h = vi.hoisted(() => ({
  ready: vi.fn(async (_model: string, _session: AbortSignal) => {}), load: vi.fn(async () => {}), fetch: vi.fn(async () => {}),
  present: false, engine: 'cloud', fail: false,
}));
vi.mock('../tts-service.js', () => ({ loadPhonon: h.load, downloadPhonon: h.fetch }));
vi.mock('../model-manager.js', () => ({ isPhononDownloaded: () => h.present }));
vi.mock('../voice-settings.js', () => ({ loadVoiceSettings: () => ({ ttsEngine: h.engine }) }));
vi.mock('../stt-service.js', () => ({ ensureSttReady: h.ready }));
vi.mock('../smart-turn.js', () => ({
  predictTurnComplete: async () => 0.9, TURN_COMPLETE_THRESHOLD: 0.5, warmUpSmartTurn: () => { if (h.fail) throw Error('open failed'); },
}));
vi.mock('../../agent/runtime.js', () => ({ preemptAgentForUrgentMessage: () => {} }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, onBroadcast: () => () => {} }));
vi.mock('../../gateway/routes/chat.js', () => ({
  submitUserMessage: async () => {  return { ok: true, messageId: 'm1' }; },
}));
vi.mock('../../config/loader.js', () => ({ getJwtSecret: () => 'secret' }));
vi.mock('../../config/platform.js', () => ({ getPrimaryAgentName: () => 'Agent' }));
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: () => ({}), recordedId: () => '' }));
vi.mock('../../memory/message-store.js', () => ({ markSpokenAloud: () => 0 }));
vi.mock('../../db/connection.js', () => ({
  getDb: () => ({ prepare: () => ({ all: () => [], get: () => undefined, run: () => ({}) }) }),
}));
vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return { createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }) };
});

const jwt = (await import('jsonwebtoken')).default;
const { verifyAndOpenVoiceSession, closeVoiceSession } = await import('../voice-ws.js');

const ws = { send: () => {}, close: () => {} };

const open = (token = jwt.sign({ userId: 'u1' }, 'secret')) => verifyAndOpenVoiceSession(ws as never, token, 'agent-1');
afterEach(() => { closeVoiceSession(ws as never); vi.clearAllMocks(); h.fail = false; });

it.each([['cloud', true, 0, 0], ['cloud', false, 0, 1], ['local', false, 1, 0]] as const)('%s with files %s', async (engine, present, starts, downloads) => {
  h.engine = engine;
  h.present = present;
  expect(await open()).toBe(true);
  expect(h.load).toHaveBeenCalledTimes(starts);
  expect(h.fetch).toHaveBeenCalledTimes(downloads);
  const signal = h.ready.mock.calls[0][1];
  expect(signal.aborted).toBe(false);
  closeVoiceSession(ws as never);
  expect(signal.aborted).toBe(true);
});

it('rejects a bad token and unwinds a failed opening', async () => {
  expect(await open('bad')).toBe(false);
  expect(h.ready).not.toHaveBeenCalled();
  h.fail = true;
  expect(await open()).toBe(false);
  expect(h.ready.mock.calls[0][1].aborted).toBe(true);
});
