// A command that prints a line wakes its watcher on that line while it keeps running: every complete
// line is reported once, a line split across two writes is joined, and an unfinished last line is not a line.
//
// The watch on the agent's own call: a line to wake on hands the command to the background, wakes the
// agent once on that line (held values blanked in it), and the command still ends with its result wake.
// The door hands `wake_on` on and labels the command from the call as the agent wrote it, so the label
// carries a saved login's name, never its value.
// The declaration: `exec` and `shell` offer `wake_on` right after `background`, so the engine accepts the
// watch instead of telling the model the argument was ignored.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

// Real children are spawned here, so the capability check must answer, not refuse.
vi.mock('../../effects/capability.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  requireAuthorized: () => ({ agentId: 'line-wake-test-agent' }),
}));
const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-line-wake', 'dojo.db'),
  };
});
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));

import { runMigrations } from '../../../db/migrations.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { noteFilledValues, noteHandedCredentialValues, forgetHandedCredentialValues } from '../../../credentials/secret-values.js';
import { runWithIdleBound } from '../process-idle-bound.js';
import { runProcess } from '../process-run.js';
import { personFirstFor } from '../person-first.js';
import { fsHandlers } from '../cat/fs.js';
import { getAllToolDefinitions } from '../definitions.js';
import { homeDir } from '../../../home.js';

const AGENT = 'line-wake-test-agent';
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

describe('a command wakes its agent on a line it prints', () => {
  it('reports each complete line once, joins a line split across two writes, and never reports an unfinished last line', async () => {
    const seen: string[] = [];
    await runWithIdleBound('/bin/zsh', ['-c', 'printf "one\\ntw"; sleep 0.2; printf "o\\nthree"'], {
      idleMs: 10_000,
      onLine: (line) => { seen.push(line); },
    });

    // `one` came whole; `two` was split as `tw` then `o` across the sleep and joined; `three` never ended its line.
    expect(seen).toEqual(['one', 'two']);
  });
});

describe('a watched background command wakes its agent once on the line it prints', () => {
  /** One watched call, as the doors call it, watching for `ready`. */
  const watchRun = (script: string): Promise<string> => runProcess({
    auditTarget: script,
    file: '/bin/zsh',
    argv: ['-c', script],
    timeout: 60_000,
    cwd: undefined,
    note: null,
    audit: () => {},
    personFirst: personFirstFor(AGENT, 'shell script "test"'),
    wakeOn: 'ready',
  });

  it('answers at once, wakes once on the watched line while the command runs, and once more with its result', async () => {
    const started = Date.now();
    const text = await watchRun('echo starting; sleep 1; echo READY now; sleep 1; echo READY again; echo done');
    expect(Date.now() - started).toBeLessThan(900);   // the call never waited on the command
    expect(text).toContain('as you asked');
    await waitFor(() => engineEvents('background_command_done').length >= 2);
    const wakes = engineEvents('background_command_done');
    expect(wakes).toHaveLength(2);                    // the second READY woke nothing
    expect(wakes[0]).toContain('printed a line with "ready": READY now');
    expect(wakes[0]).toContain('It is still running');
    expect(wakes[1]).toContain('done');
  });

  /** A value a call still holds, printed on the watched line, goes to the agent blanked. */
  const watchedLineBlanks = async (value: string): Promise<void> => {
    const release = noteFilledValues(AGENT, [value]);
    await watchRun(`echo "READY ${value}"; sleep 1`);
    release();                                        // as the tool door does once its call has answered
    await waitFor(() => engineEvents('background_command_done').length >= 2);
    const wake = engineEvents('background_command_done')[0];
    expect(wake).toContain('printed a line with "ready"');
    expect(wake).not.toContain(value);
    expect(wake).toContain('<redacted-credential>');
    forgetHandedCredentialValues(AGENT);
  };

  it('blanks a held value of eight characters printed on the watched line', () => watchedLineBlanks('k3m9w2q7'));

  it('blanks a held value of four characters printed on the watched line', () => watchedLineBlanks('t7q2'));

  it('blanks a line of a hidden file the command prints on the watched line', async () => {
    const LINE = 'ready plain-line-of-a-hidden-file-1234';
    fs.mkdirSync(path.join(homeDir(), '.kube'), { recursive: true });
    fs.writeFileSync(path.join(homeDir(), '.kube', 'config'), `${LINE}\n`);
    await watchRun('cat ~/.kube/config; sleep 1');
    await waitFor(() => engineEvents('background_command_done').length >= 2);
    const wake = engineEvents('background_command_done')[0];
    expect(wake).toContain('printed a line with "ready"');
    expect(wake).not.toContain('plain-line-of-a-hidden-file-1234');
  });
});

describe('the shell door hands the watch on and names the command as the agent wrote it', () => {
  const VALUE = 'zq9-filled-value-1';
  /** One shell call driven through the real handler: `args` are the filled ones, `asWritten` the call before filling. */
  const shellCall = (args: Record<string, unknown>, asWritten: Record<string, unknown>): Promise<{ content: string }> =>
    fsHandlers.shell({
      agentId: AGENT, args, toolCall: { id: 'c1', name: 'shell', arguments: asWritten },
    } as never);

  it('wakes on the watched line with the call as written as its label, and never shows the filled value', async () => {
    noteHandedCredentialValues(AGENT, [VALUE]);   // as the fill door does with a saved login's value
    const started = Date.now();
    const answer = await shellCall(
      { script: `echo "READY ${VALUE}"; sleep 1`, wake_on: 'ready', timeout: 60_000 },
      { script: `echo "READY {{cred:demo.token}}"; sleep 1`, wake_on: 'ready' },
    );
    expect(Date.now() - started).toBeLessThan(900);   // the call never waited on the command
    expect(answer.content).toContain('as you asked');
    await waitFor(() => engineEvents('background_command_done').length >= 2);
    const wakes = engineEvents('background_command_done');
    expect(wakes).toHaveLength(2);
    expect(wakes[0]).toContain('printed a line with "ready"');
    // The label is the call as the agent wrote it: the saved login's name, not its filled value.
    expect(wakes[0]).toContain('{{cred:demo.token}}');
    expect(wakes[1]).not.toContain(VALUE);
    expect(wakes[0]).not.toContain(VALUE);
    forgetHandedCredentialValues(AGENT);
  });

  it('a wake_on of only spaces is no watch: the call answers inline with the output', async () => {
    const answer = await shellCall(
      { script: 'echo ready inline', wake_on: '   ' },
      { script: 'echo ready inline', wake_on: '   ' },
    );
    expect(answer.content).toContain('ready inline');
    expect(answer.content).not.toContain('as you asked');
    expect(engineEvents('background_command_done')).toHaveLength(0);
  });
});

describe('exec and shell declare the watch they act on', () => {
  /** The tool's wire properties as declared, in declaration order. */
  const propsOf = (name: string): Record<string, { type?: string }> =>
    getAllToolDefinitions().find((d) => d.name === name)!.input_schema.properties as Record<string, { type?: string }>;

  const offersWakeOnAfterBackground = (name: string): void => {
    const props = propsOf(name);
    expect(props.wake_on?.type).toBe('string');
    const keys = Object.keys(props);
    expect(keys.indexOf('wake_on')).toBe(keys.indexOf('background') + 1);
  };

  it('exec declares wake_on of type string right after background', () => offersWakeOnAfterBackground('exec'));

  it('shell declares wake_on of type string right after background', () => offersWakeOnAfterBackground('shell'));
});
