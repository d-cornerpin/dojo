// A helper's answer that comes back after the turn is read by the cloud voice to its last sentence, and the
// page is released.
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
const { closeVoiceSession, speakLateAnswer } = await import('../voice-ws.js');
const { cloud, sent, spokenTurn, ws } = await import('./helpers/voice-world.js');

afterEach(() => { closeVoiceSession(ws as never); });

describe('a late answer in the cloud voice', () => {
  it('is said whole and ends', async () => {
    await spokenTurn(runMigrations);
    speakLateAnswer('agent-1', 'The shop opens at nine. It closes at five.', 'm1', 'r1');
    await vi.waitFor(() => expect(sent.some((m) => m.type === 'voice:tts_end')).toBe(true));
    expect(cloud.pushed.join(' ')).toBe('The shop opens at nine. It closes at five.');
  });
});
