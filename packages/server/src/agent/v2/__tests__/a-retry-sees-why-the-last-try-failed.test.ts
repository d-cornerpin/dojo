// A recovery note tells the agent why its last try failed, so the retry it wakes for can do differently. The note
// must reach the model's view of the next turn. Through the real recovery cascade and the real assembler.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
  getDbPath: () => ':memory:',
}));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { assembleContext } from '../../../memory/assembler.js';
import { initState } from '../state.js';
import { recoverFromError } from '../recovery.js';
import { endTurnContext } from '../../turn-context.js';

const AGENT = 'primary';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  const db = mockDb.current;
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 64000, 1)`).run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config, classification) VALUES ('primary', 'Primary', 'm', 'idle', '{}', 'sensei')").run();
  insertMessage({ id: 'ask-1', agentId: AGENT, role: 'user', content: 'Summarize the whole build log for me', turnNumber: 1, channel: 'dashboard', senderId: 'owner',
    inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }) });
});
afterEach(() => { endTurnContext(AGENT); mockDb.current?.close(); mockDb.current = null; });

const turn = () => initState({ agentId: AGENT, turnNumber: 1, lastUserMessageContent: 'Summarize the whole build log for me' } as unknown as Parameters<typeof initState>[0]);

describe('a retry sees why the last try failed', () => {
  it('a reply over the output limit: the next view carries the note to be more concise', async () => {
    await recoverFromError(turn(), new Error('max_output_tokens exceeded for this request'), { isUserFacingTurn: true });
    const view = await assembleContext(AGENT, 'm');
    expect(view.eventsLane, 'the note rides the events block in front of the model').toContain('exceeded the output token limit');
  });
});
