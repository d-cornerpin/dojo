// The agent can ask for the background itself: `background: true` hands the command over as soon as
// it has started, the call answers at once, and the Dojo wakes the agent with the result when the
// command ends. Without the flag the call waits for the command, as before.
//
// Driven through the real `shell` handler; the command waits on its own sleep, so nothing here bets
// on more than the sleep it asks for. The last case reads the tool schemas as the agent is offered
// them, where the flag is declared.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const AGENT = 'agent-asked-bg';
vi.mock('../../effects/capability.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  requireAuthorized: () => ({ agentId: 'agent-asked-bg' }),
}));
const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-asked-bg', 'dojo.db'),
  };
});
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));

import { runMigrations } from '../../../db/migrations.js';
import { fsHandlers } from '../cat/fs.js';
import { getAllToolDefinitions } from '../definitions.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';

const db = (): Database.Database => mockDb.current!;
const shell = async (args: Record<string, unknown>): Promise<string> =>
  (await fsHandlers.shell({ agentId: AGENT, args: { timeout: 60_000, ...args } } as never)).content;
const waitFor = async (pred: () => boolean): Promise<void> => { while (!pred()) await new Promise((r) => setTimeout(r, 20)); };
const engineEvents = (intent: string): string[] => (db().prepare(
  'SELECT content FROM messages WHERE agent_id = ? AND origin_intent = ? ORDER BY seq',
).all(AGENT, intent) as Array<{ content: string }>).map((r) => r.content);
/** Commands the engine still owns as this agent's background jobs. */
const handOffRows = (): number => (db().prepare('SELECT COUNT(*) AS n FROM background_commands').get() as { n: number }).n;

beforeEach(() => {
  mockDb.current?.close();
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Main', 'working', '1970-01-01')`).run(AGENT);
  db().prepare(`INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-1', ?, 'dashboard', 'owner')`).run(AGENT);
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(AGENT);
  clearPlatformConfigCache();
});

describe('the agent can send a command to the background on purpose', () => {
  it('background: true answers before the command ends, and its result wakes the agent once', async () => {
    const started = Date.now();
    const text = await shell({ script: 'sleep 1; echo built', background: true });
    expect(Date.now() - started).toBeLessThan(900);           // the call did not wait for the sleep
    expect(text).toContain('as you asked');
    expect(text).toContain('pid ');
    expect(handOffRows()).toBe(1);                            // the running command is on the record
    await waitFor(() => engineEvents('background_command_done').length > 0);
    expect(engineEvents('background_command_done')).toHaveLength(1);
    expect(engineEvents('background_command_done')[0]).toContain('built');
    await waitFor(() => handOffRows() === 0);                 // off the record once the result is saved
  });

  it('background: false, and no background at all, answer inline and wake nobody', async () => {
    expect(await shell({ script: 'sleep 1; echo built', background: false })).toBe('stdout:\nbuilt');
    expect(await shell({ script: 'sleep 1; echo built' })).toBe('stdout:\nbuilt');
    expect(engineEvents('background_command_done')).toHaveLength(0);
  });

  it('a command that never started answers with its failure at once, not as moved to the background', async () => {
    const text = (await fsHandlers.exec({ agentId: AGENT, args: { timeout: 60_000, argv: ['no-such-program-xyz'], background: true } } as never)).content;
    expect(text).toContain('command not found');
    expect(text).not.toContain('as you asked');
    expect(handOffRows()).toBe(0);
    await new Promise((r) => setTimeout(r, 300));
    expect(engineEvents('background_command_done')).toHaveLength(0);
  });

  it('the exec and shell schemas offer background as a boolean right after timeout', () => {
    for (const name of ['exec', 'shell']) {
      const def = getAllToolDefinitions().find((d) => d.name === name);
      expect(def, `${name} is not defined`).toBeDefined();
      const props = def!.input_schema.properties as Record<string, { type?: string }>;
      const keys = Object.keys(props);
      expect(keys[keys.indexOf('background') - 1]).toBe('timeout');
      expect(props.background.type).toBe('boolean');
    }
  });
});
