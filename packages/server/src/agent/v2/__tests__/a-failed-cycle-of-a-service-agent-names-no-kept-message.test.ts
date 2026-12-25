// A Dreamer or Healer cycle answers nobody's message: when its model call fails, the line in its chat says
// nothing about a message being kept. Through the real turn entry, with the cycle's row as the engine writes it.

import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/spied-turn.js')).connectionMock());
vi.mock('../../../gateway/ws.js', async () => (await import('./helpers/spied-turn.js')).deafSocketMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/spied-turn.js')).modelMock(await orig()));
vi.mock('../../../config/platform.js', async () => (await import('./helpers/spied-turn.js')).platformMock());
vi.mock('../../../healer/injury-recovery.js', async () => (await import('./helpers/spied-turn.js')).injuryMock());
vi.mock('../../../logger.js', async () => (await import('./helpers/spied-turn.js')).loggerMock());

import { mockDb, broadcastSpy, callModelSpy, migratedDb } from './helpers/spied-turn.js';
import { runV2Turn } from '../loop.js';
import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { AgentError } from '../../errors.js';
import { classifyProviderErrorText } from '../../provider-error.js';

afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a service agent\'s cycle on an account with no credit', () => {
  it('shows the failure and never says a message is kept', async () => {
    const db = migratedDb(runMigrations);
    mockDb.current = db;
    db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'Test', 'anthropic', 'api_key')`).run();
    db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
                VALUES ('m', 'p', 'Test Model', 'test-1', '["tools"]', 200000, 1)`).run();
    db.prepare(`INSERT INTO agents (id, name, model_id, status, config) VALUES ('dreamer', 'Dreamer', 'm', 'idle', '{}')`).run();
    insertMessage({ id: 'cycle', agentId: 'dreamer', role: 'user', content: 'Read this batch and file what matters.', originIntent: 'dream_cycle' });
    const words = 'API error 402: {"error":{"message":"Insufficient Balance"}}';
    callModelSpy.mockRejectedValue(new AgentError(words, 'dreamer', { code: 'MODEL_CALL_FAILED', provider: classifyProviderErrorText(words) }));

    await runV2Turn('dreamer');

    expect(callModelSpy).toHaveBeenCalled();
    const lines = broadcastSpy.mock.calls.map((c) => c[0] as { type?: string; error?: string }).filter((e) => e.type === 'chat:error');
    expect(lines.length, 'the failure is still shown').toBeGreaterThan(0);
    expect(lines.map((e) => e.error).join(' ')).not.toContain('Your message is kept');
  });
});
