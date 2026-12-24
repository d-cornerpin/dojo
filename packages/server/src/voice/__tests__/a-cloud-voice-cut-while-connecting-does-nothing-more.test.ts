// Voice closed while the cloud voice is still connecting: nothing is said or sent afterwards, the connection
// is closed and no listener stays.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../stt-service.js', async () => (await import('./helpers/voice-world.js')).sttMock());
vi.mock('../smart-turn.js', async () => (await import('./helpers/voice-world.js')).smartTurnMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/voice-world.js')).wsMock());
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<object>()), getJwtSecret: () => 'secret' }));
vi.mock('../../db/connection.js', async () => (await import('./helpers/voice-world.js')).dbMock());
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: () => ({}), recordedId: () => '', recordHeld: () => ({}) }));
vi.mock('../hume-engine.js', async () => (await import('./helpers/voice-world.js')).cloudEngineMock());
vi.mock('../voice-settings.js', async (orig) => (await import('./helpers/voice-world.js')).cloudSettingsMock(await orig()));
vi.mock('../tts-service.js', async (orig) => (await import('./helpers/voice-world.js')).ttsMock(await orig()));

const { runMigrations } = await import('../../db/migrations.js');
const { closeVoiceSession, pushVoiceFiller } = await import('../voice-ws.js');
const { cloud, emit, sent, spokenTurn, ws } = await import('./helpers/voice-world.js');

afterEach(() => { closeVoiceSession(ws as never); });

describe('a cloud voice cut while it connects', () => {
  it('speaks nothing, sends nothing and closes its connection', async () => {
    await spokenTurn(runMigrations);
    let connected = (): void => {};
    cloud.connect = new Promise<void>((resolve) => { connected = resolve; });
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: 'Let me see.', done: false });
    pushVoiceFiller('agent-1', 'On it.');
    closeVoiceSession(ws as never);
    const frames = sent.length;
    connected();
    await vi.waitFor(() => expect(cloud.closes).toBe(1));
    expect(cloud.pushed).toEqual([]);
    expect(sent).toHaveLength(frames);
  });
});
