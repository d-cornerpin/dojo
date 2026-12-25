// The short id history_search prints names the message: history_get and recall_recent_thread take it as it stands.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const AGENT = 'agent-ids';
const OTHER = 'agent-other';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'short-id-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../../../db/connection.js');
const migrations = await import('../../../../db/migrations.js');
const { executeTool, toolResultOf } = await import('../../index.js');

const OLDER = '11111111-aaaa-4aaa-8aaa-000000000001';
const DINNER = 'cddf7270-aaaa-4aaa-8aaa-000000000002';
const THEIRS = 'beefbeef-aaaa-4aaa-8aaa-000000000003';

beforeAll(() => {
  migrations.runMigrations();
  const db = connection.getDb();
  for (const id of [AGENT, OTHER]) {
    db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, ?, 'idle', '{}', 'sensei')").run(id, id);
  }
  const row = db.prepare("INSERT INTO messages (seq, id, agent_id, role, lane, content) VALUES (?, ?, ?, 'user', 'owner', ?)");
  row.run(1, OLDER, AGENT, 'Order printer paper.');
  row.run(2, DINNER, AGENT, 'The anniversary dinner is on Friday.');
  row.run(3, THEIRS, OTHER, 'A note only the other agent holds.');
  // Engine notices stored with built ids: their first eight characters are the same.
  row.run(4, 'promise-cmt:aaa-1000', AGENT, 'PROMISE DUE: ring the plumber.');
  row.run(5, 'promise-cmt:bbb-2000', AGENT, 'PROMISE DUE: ring the glazier.');
});

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const run = async (name: string, args: Record<string, unknown>): Promise<string> =>
  toolResultOf(await executeTool(AGENT, { id: `c-${name}`, name, arguments: args })).content;

describe('an id a search prints', () => {
  it('is read by history_get exactly as printed', async () => {
    const found = await run('history_search', { pattern: 'anniversary', scope: 'messages' });
    const printed = /\[id=(\S+) /.exec(found)![1];
    expect(printed).toBe('cddf7270');
    expect(await run('history_get', { id: printed })).toContain('The anniversary dinner is on Friday.');
  });

  it('tells two reminders with built ids apart', async () => {
    const found = await run('history_search', { pattern: 'glazier', scope: 'messages' });
    const printed = /\[id=(\S+) /.exec(found)![1];
    const read = await run('history_get', { id: printed });
    expect(read).toContain('ring the glazier');
    expect(read).not.toContain('ring the plumber');
  });

  it('pages recall_recent_thread from that message back', async () => {
    const older = await run('recall_recent_thread', { before_id: 'cddf7270' });
    expect(older).toContain('Order printer paper.');
    expect(older).not.toContain('anniversary');
  });

  it('never reads another agent\'s message', async () => {
    const out = await run('history_get', { id: 'beefbeef' });
    expect(out).toContain('does not belong to this agent');
    expect(out).not.toContain('only the other agent holds');
  });

  it('is not guessed from fewer characters than a search prints', async () => {
    expect(await run('history_get', { id: 'cddf' })).toContain('Unknown ID format');
  });
});
