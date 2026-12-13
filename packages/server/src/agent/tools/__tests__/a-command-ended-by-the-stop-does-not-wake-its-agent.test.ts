// A background command ended after the owner's Stop leaves the agent a notice but does not start a turn;
// one that ends by itself still wakes the agent. Driven through the real `shell` handler.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const AGENT = 'stop-wake-test-agent';
vi.mock('../../effects/capability.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  requireAuthorized: () => ({ agentId: 'stop-wake-test-agent' }),
}));
const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-stop-wake', 'dojo.db'),
  };
});
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const handleMessage = vi.fn(async () => undefined);
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage }) }));

import { runMigrations } from '../../../db/migrations.js';
import { fsHandlers } from '../cat/fs.js';
import { notifyUserStop } from '../../stop-waiters.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';

const db = (): Database.Database => mockDb.current!;
const shell = async (args: Record<string, unknown>): Promise<string> =>
  (await fsHandlers.shell({ agentId: AGENT, args: { timeout: 60_000, ...args } } as never)).content;
const waitFor = async (pred: () => boolean): Promise<void> => { while (!pred()) await new Promise((r) => setTimeout(r, 20)); };
/** Commands the engine still owns as this agent's background jobs. */
const handOffRows = (): number => (db().prepare('SELECT COUNT(*) AS n FROM background_commands').get() as { n: number }).n;

beforeEach(() => {
  handleMessage.mockClear();
  mockDb.current?.close();
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Main', 'working', '1970-01-01')`).run(AGENT);
  db().prepare(`INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-1', ?, 'dashboard', 'owner')`).run(AGENT);
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(AGENT);
  clearPlatformConfigCache();
});

describe('a command ended by the owner Stop does not wake its agent', () => {
  it('saves a notice that the Stop ended it and starts no turn', async () => {
    await shell({ script: 'sleep 1; echo built', background: true });
    notifyUserStop(AGENT);
    await waitFor(() => handOffRows() === 0);
    expect(handleMessage).not.toHaveBeenCalled();
    const notice = db().prepare('SELECT content FROM messages WHERE agent_id = ? ORDER BY seq DESC LIMIT 1').get(AGENT) as { content: string };
    expect(notice.content).toContain('owner pressed Stop');
  });

  it('a command that ends by itself still wakes its agent once', async () => {
    await shell({ script: 'sleep 1; echo built', background: true });
    await waitFor(() => handOffRows() === 0);
    expect(handleMessage).toHaveBeenCalledTimes(1);
  });
});
