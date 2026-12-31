// A voice socket's world for its tests: the speech engines faked, the event bus in memory, the socket's frames kept.
// Each file mocks, with paths relative to itself (these are for a file in `voice/__tests__`):
//
//   vi.mock('hume', () => ({ HumeClient: class {} }));
//   vi.mock('../hume-engine.js', async () => (await import('./helpers/voice-world.js')).humeEngineMock());
//   vi.mock('../tts-service.js', async (orig) => (await import('./helpers/voice-world.js')).ttsMock(await orig()));
//   vi.mock('../stt-service.js', async () => (await import('./helpers/voice-world.js')).sttMock());
//   vi.mock('../smart-turn.js', async () => (await import('./helpers/voice-world.js')).smartTurnMock());
//   vi.mock('../../gateway/ws.js', async () => (await import('./helpers/voice-world.js')).wsMock());
//   vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<object>()), getJwtSecret: () => 'secret' }));
import Database from 'better-sqlite3';
import type { WsEvent } from '@dojo/shared';

const bus = new Set<(e: WsEvent) => void>();
export const emit = (e: WsEvent): void => { for (const h of [...bus]) h(e); };
/** What the fake engine spoke, the transcripts it will hear next, and the JSON frames the socket sent. */
export const spoken: string[] = [];
export const heard: string[] = [];
export const sent: Array<Record<string, unknown>> = [];
export const ws = { send: (s: unknown) => { if (typeof s === 'string') sent.push(JSON.parse(s) as Record<string, unknown>); }, close: () => {} };

export const humeEngineMock = () => ({ isHumeConfigured: () => false, HumeStreamSession: class {} });
export const ttsMock = (orig: object) => ({
  ...orig, downloadPhonon: async () => {}, loadPhonon: async () => ({}),
  async* synthesizeClauseStream(queue: AsyncIterable<string>) { for await (const c of queue) { spoken.push(c); yield { text: c, pcm: new Float32Array(4), sampleRate: 24000 }; } },
});
export const sttMock = () => ({ transcribeBuffer: async () => ({ text: heard.shift() ?? '', durationMs: 1 }), ensureSttReady: async () => {},
  DEFAULT_STT_MODEL_KEY: 'moonshine-base', parseSttModelKey: () => ({ kind: 'moonshine' }), pcmFloatToWav: () => Buffer.from('wav') });
export const smartTurnMock = () => ({ predictTurnComplete: async () => null, TURN_COMPLETE_THRESHOLD: 0.5, warmUpSmartTurn: async () => {} });
export const wsMock = () => ({
  broadcast: emit, onBroadcast: (h: (e: WsEvent) => void) => { bus.add(h); return () => { bus.delete(h); }; }, stampPersistedRow: (e: unknown) => e,
});

/** Opens a voice session of `agentId` on the fake socket. */
export async function openVoice(agentId: string): Promise<void> {
  const jwt = (await import('jsonwebtoken')).default;
  (await import('../../voice-ws.js')).verifyAndOpenVoiceSession(ws as never, jwt.sign({ userId: 'u1' }, 'secret'), agentId);
}

/** A database of its own (`dbMock`), for a file with no other: agent-1 with a spoken request m1 its turn serves. */
const store: { db: Database.Database | null } = { db: null };
export const dbMock = () => ({ getDb: () => store.db!, closeDb: () => {}, getDbPath: () => ':memory:' });
export async function spokenTurn(runMigrations: () => void): Promise<void> {
  store.db = new Database(':memory:');
  runMigrations();
  store.db.prepare("INSERT INTO agents (id, name, status, created_at, updated_at) VALUES ('agent-1', 'agent-1', 'idle', datetime('now'), datetime('now'))").run();
  store.db.prepare("INSERT INTO messages (id, agent_id, role, content, channel, lane, created_at) VALUES ('m1', 'agent-1', 'user', 'a request', 'voice', 'owner', ?)").run(Date.now());
  await openVoice('agent-1');
  (await import('../../../agent/turn-context.js')).openTurnContext('agent-1').root = { kind: 'ask', id: 'm1', sourceMessageId: 'm1' };
}

/** A cloud voice stand-in: what it was given, how often it was closed, and a connect that can be held open. */
export const cloud = { pushed: [] as string[], closes: 0, connect: Promise.resolve() as Promise<void>,
  sound: undefined as ((wav: Buffer) => void) | undefined };
export const cloudEngineMock = () => ({
  isHumeConfigured: () => true,
  HumeStreamSession: class {
    async open(): Promise<void> { await cloud.connect; }
    set onWav(send: (wav: Buffer) => void) { cloud.sound = send; }
    push(text: string): void { cloud.pushed.push(text); }
    flush(): void {}
    setDescription(): void {}
    async close(): Promise<void> { cloud.closes++; }
  },
});
export const cloudSettingsMock = (orig: { loadVoiceSettings: () => object }) =>
  ({ ...orig, loadVoiceSettings: () => ({ ...orig.loadVoiceSettings(), ttsEngine: 'cloud' }) });
