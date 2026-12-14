// A watched command that goes quiet is stopped at its timeout: the silent window still applies to a
// background watch, and the agent is woken with the stop, not left waiting on a quiet server forever.
// A command that prints its watched line before the window closes is not stopped.
// The declaration: `exec` and `shell` describe `wake_on` with the timeout in it, so the model knows.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

// Real children are spawned here, so the capability check must answer, not refuse.
vi.mock('../../effects/capability.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  requireAuthorized: () => ({ agentId: 'silent-window-test-agent' }),
}));
const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-silent-window', 'dojo.db'),
  };
});
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));

import { runMigrations } from '../../../db/migrations.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { runProcess } from '../process-run.js';
import { personFirstFor } from '../person-first.js';
import { getAllToolDefinitions } from '../definitions.js';

const AGENT = 'silent-window-test-agent';
const db = (): Database.Database => mockDb.current!;
const waitFor = async (pred: () => boolean): Promise<void> => { while (!pred()) await new Promise((r) => setTimeout(r, 20)); };
const engineEvents = (intent: string): string[] => (db().prepare(
  'SELECT content FROM messages WHERE agent_id = ? AND origin_intent = ? ORDER BY seq',
).all(AGENT, intent) as Array<{ content: string }>).map((r) => r.content);

beforeEach(() => {
  mockDb.current?.close();
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Main', 'working', '1970-01-01')`).run(AGENT);
  db().prepare(`INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-1', ?, 'dashboard', 'owner')`).run(AGENT);
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(AGENT);
  clearPlatformConfigCache();
});

/** One watched call, as the doors call it, watching for `ready` with the given silence bound. */
const watchRun = (script: string, timeout: number): Promise<string> => runProcess({
  auditTarget: script,
  file: '/bin/zsh',
  argv: ['-c', script],
  timeout,
  cwd: undefined,
  note: null,
  audit: () => {},
  personFirst: personFirstFor(AGENT, 'shell script "test"'),
  wakeOn: 'ready',
});

describe('a watched command that goes quiet is stopped at its timeout', () => {
  it('wakes the agent with the stop when a silent command outlives its window', async () => {
    await watchRun('sleep 5', 600);
    await waitFor(() => engineEvents('background_command_done').length >= 1);
    const wake = engineEvents('background_command_done')[0];
    // The stop is named as a silence stop, not a silent failure: the agent knows why it died.
    expect(wake).toContain('stopped: no output for');
    expect(wake).toContain('SIGTERM');
  });

  it('does not stop a command that prints its watched line before the window closes', async () => {
    await watchRun('sleep 1; echo READY', 3000);
    await waitFor(() => engineEvents('background_command_done').length >= 1);
    const wake = engineEvents('background_command_done')[0];
    expect(wake).toContain('printed a line with "ready"');
    expect(wake).not.toContain('stopped');
  });
});

describe('exec and shell declare the watch with its timeout', () => {
  it('both describe wake_on as mentioning the timeout', () => {
    for (const name of ['exec', 'shell']) {
      const props = getAllToolDefinitions().find((d) => d.name === name)!.input_schema.properties as Record<string, { description?: string }>;
      expect(props.wake_on?.description, name).toContain('timeout');
    }
  });
});
