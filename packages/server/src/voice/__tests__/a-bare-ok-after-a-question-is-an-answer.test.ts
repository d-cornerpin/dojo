// In dashboard voice a bare "sure" is sent when the answer before it asked something, anywhere in it; after a plain
// statement it starts nothing.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

const submit = vi.hoisted(() => vi.fn(async () => ({ ok: true, messageId: 'm2' })));

vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../hume-engine.js', async () => (await import('./helpers/voice-world.js')).humeEngineMock());
vi.mock('../tts-service.js', async (orig) => (await import('./helpers/voice-world.js')).ttsMock(await orig()));
vi.mock('../stt-service.js', async () => (await import('./helpers/voice-world.js')).sttMock());
vi.mock('../smart-turn.js', async () => (await import('./helpers/voice-world.js')).smartTurnMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/voice-world.js')).wsMock());
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<object>()), getJwtSecret: () => 'secret' }));
vi.mock('../../db/connection.js', async () => (await import('./helpers/voice-world.js')).dbMock());
vi.mock('../../agent/runtime.js', () => ({ preemptAgentForUrgentMessage: () => {} }));
vi.mock('../../gateway/routes/chat.js', () => ({ submitUserMessage: submit }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));

import { getDb } from '../../db/connection.js';
import { runMigrations } from '../../db/migrations.js';
import { endTurnContext } from '../../agent/turn-context.js';
import { closeVoiceSession, handleVoiceMessage } from '../voice-ws.js';
import { heard, spokenTurn, ws } from './helpers/voice-world.js';

async function sureAfter(answer: string): Promise<void> {
  await spokenTurn(runMigrations);
  getDb().prepare("INSERT INTO messages (id, agent_id, role, content, created_at) VALUES ('a1', 'agent-1', 'assistant', ?, ?)").run(answer, Date.now());
  heard.push('Sure.');
  await handleVoiceMessage(ws as never, Buffer.from(new Float32Array(8000).buffer));
  await handleVoiceMessage(ws as never, JSON.stringify({ type: 'utterance_end' }));
  await new Promise((r) => setTimeout(r, 20));
}

beforeEach(() => { submit.mockClear(); });
afterEach(() => { closeVoiceSession(ws as never); endTurnContext('agent-1'); });

describe('a bare "sure" in dashboard voice', () => {
  it('is sent after a question in the middle of the answer', async () => {
    await sureAfter('Shall I book it? It is by the window.');
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('starts nothing after a plain statement', async () => {
    await sureAfter('I booked the table by the window.');
    expect(submit).not.toHaveBeenCalled();
  });
});
