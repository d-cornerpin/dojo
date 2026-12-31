// An agent breaks with tasks unfinished: the main agent hears how many (five at most), and the Healer reads for each
// what it waits on and since when, held ones with their reason.
import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
}));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: vi.fn(async () => undefined) }) }));
vi.mock('../../agent/a2a-transport.js', () => ({ deliverA2AMessage: vi.fn(async () => ({ delivered: true })) }));
vi.mock('../../services/imessage-bridge.js', () => ({ sendAlert: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { onAgentInjured } from '../injury-recovery.js';
import { deliverA2AMessage } from '../../agent/a2a-transport.js';
import { renderInstant } from '../../memory/message-stamp.js';

const AT = Date.now() - 3_600_000;

beforeEach(() => {
  const d = mockDb.current = new Database(':memory:');
  runMigrations();
  d.prepare("INSERT INTO agents (id, name, status) VALUES ('ag', 'Helper', 'error'), ('hl', 'Healer', 'idle'), ('mn', 'Main', 'idle')").run();
  d.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('healer_agent_id', 'hl'), ('primary_agent_id', 'mn')").run();
  clearPlatformConfigCache();
  const put = d.prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at, hold_kind, hold_reason, hold_at)
    VALUES (?, 'task', 'ag', 'owner', 'tracker', ?, 'claimed', 'task', 1, 0, ?, ?, ?, ?, ?, ?)`);
  for (let i = 0; i < 6; i++) put.run(`task-000${i}`, `r${i}`, `Chapter ${i}`, AT, AT + i, null, null, null);
  put.run('task-held', 'r9', 'Sign the lease', AT, AT + 9, 'blocked', 'the landlord', AT + 60_000);
  vi.useFakeTimers({ now: Date.now() });
});
afterEach(() => { vi.useRealTimers(); mockDb.current?.close(); mockDb.current = null; clearPlatformConfigCache(); });

it('both are told of the same tasks, and each task named says what it waits on', async () => {
  onAgentInjured('ag', 'tool_result malformed');
  await vi.runAllTimersAsync();
  const notice = mockDb.current!.prepare("SELECT content FROM messages WHERE agent_id = 'mn' ORDER BY seq DESC LIMIT 1").get() as { content: string };
  expect(notice.content).toContain('5 of its tasks stalled.');
  const alert = vi.mocked(deliverA2AMessage).mock.calls[0][0].payload;
  expect(alert).toContain(`"Sign the lease" [task-hel] has been held since ${renderInstant(AT + 60_000)}: blocked by its worker, waiting on: the landlord`);
  expect(alert.match(/^ {2}- /gm)).toHaveLength(5);
  expect(alert).toContain(`"Chapter 5" [task-000] has not moved since ${renderInstant(AT)}`);
});
