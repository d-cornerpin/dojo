// The Dreamer reads a long conversation whole: the part a leaf summary covers comes as that summary, the part no
// summary covers comes as its own lines, and nothing from the middle is cut.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../config/platform.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getPrimaryAgentId: () => 'primary', getDreamerAgentId: () => 'dreamer', isSetupCompleted: () => true,
}));
const handleMessage = vi.hoisted(() => vi.fn(async (_id: string, _text: string) => undefined));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage }) }));
vi.mock('../../agent/primary-ready.js', () => ({ primaryReady: () => true }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/spawner.js', () => ({ spawnAgent: vi.fn() }));
vi.mock('../../agent/v2/counterparty.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), rehomeUnclaimedEngineEvents: vi.fn() }));
vi.mock('../../agent/session-forget.js', () => ({ forgetSessionScratch: vi.fn(async () => undefined) }));
vi.mock('../../memory/shape-judgment.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), settleFiller: vi.fn(async () => undefined) }));

import { runMigrations } from '../../db/migrations.js';
import { archiveConversation } from '../archive-store.js';
import { insertMessage } from '../../memory/message-store.js';
import { runDreamingCycle } from '../maintenance.js';

const line = (i: number): string => `Step ${i} of the garden plan: ${'the raised beds need compost and a drip line before spring planting. '.repeat(14)}`;
const TALK = Array.from({ length: 40 }, (_, i) => ({ id: `m-${i}`, role: i % 2 ? 'assistant' : 'user', content: line(i), createdAt: '2026-11-17 09:00:00' }));
const MIDDLE = 'The owner chose the north fence for the tomatoes.';

beforeEach(() => {
  handleMessage.mockClear();
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  const db = mockDb.current;
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai-compatible', 'api_key')").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, is_enabled)
              VALUES ('m', 'p', 'M', 'm', '["text"]', 200000, 4096, 1)`).run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES ('primary', 'Main', 'm', 'idle', '{}')").run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, parent_agent, config) VALUES ('dreamer', 'Dreamer', 'm', 'idle', 'primary', '{}')").run();
  archiveConversation({ agentId: 'primary', messages: TALK, messageCount: 40, tokenCount: 10_000, earliestAt: '2026-11-17 09:00:00', latestAt: '2026-11-17 10:00:00' });
  for (const m of TALK) insertMessage({ id: m.id, agentId: 'primary', role: m.role as 'user', content: m.content });
  // A compaction folded messages 0 to 29 into one leaf; 30 to 39 are the reset tail no summary covers.
  db.prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at)
              VALUES ('leaf-1', 'primary', 0, 'leaf', ?, 50, '2026-11-17 09:00:00', '2026-11-17 09:40:00')`).run(`Garden planning. ${MIDDLE}`);
  for (let i = 0; i < 30; i++) db.prepare("INSERT INTO summary_messages (summary_id, message_id) VALUES ('leaf-1', ?)").run(`m-${i}`);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the Dreamer reads a long conversation whole', () => {
  it('sees the middle through its leaf once, and the uncovered tail as its own lines', async () => {
    await runDreamingCycle();
    await vi.waitFor(() => expect(handleMessage).toHaveBeenCalledTimes(1));
    const text = handleMessage.mock.calls[0][1];
    expect(text.split(MIDDLE).length - 1).toBe(1);
    expect(text).not.toContain('Step 15 of the garden plan');
    for (const i of [30, 35, 39]) expect(text).toContain(`Step ${i} of the garden plan`);
    expect(text).not.toContain('elided');
  });
});
