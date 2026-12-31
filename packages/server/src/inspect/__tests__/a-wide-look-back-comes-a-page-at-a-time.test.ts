// A look back over more than one page of rows comes a page at a time: the answer says more follow and the call
// that fetches them. Conversation and timeline, through dojo_inspect on a real database file.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'inspect-pages-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../db/connection.js');
const migrations = await import('../../db/migrations.js');
const platform = await import('../../config/platform.js');
const { executeTool, toolResultOf } = await import('../../agent/tools/index.js');

const MAIN = 'agent-main';
const ROWS = 250;
const T0 = Date.UTC(2026, 0, 1);

beforeAll(() => {
  migrations.runMigrations();
  const db = connection.getDb();
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, 'main', 'idle', '{}', 'sensei')").run(MAIN);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  platform.clearPlatformConfigCache();
  const add = db.prepare(`INSERT INTO messages (id, agent_id, lane, role, content, created_at, sent_at)
    VALUES (?, ?, 'owner', 'user', ?, ?, ?)`);
  for (let i = 0; i < ROWS; i++) add.run(`m-${i}`, MAIN, `note number ${i}.`, T0 + i * 1000, T0 + i * 1000);
});
afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const look = async (args: Record<string, unknown>): Promise<string> =>
  toolResultOf(await executeTool(MAIN, { id: `call-${Math.random()}`, name: 'dojo_inspect', arguments: args })).content;

describe('a wide look back comes a page at a time', () => {
  it.each([
    ['conversation', { what: 'conversation', agent: MAIN, since: String(T0) }],
    ['timeline', { what: 'timeline', agent: MAIN, since: String(T0), include: ['messages'] }],
  ])('%s: the first page, then the rest from where it says', async (_view, args) => {
    const first = await look(args);
    expect(first).toContain('note number 199.');
    expect(first).not.toContain('note number 200.');
    expect(first).toMatch(/200 (messages|records) on this page/);
    const since = /More follow.*?since "(\d+)"/.exec(first)?.[1];
    expect(since).toBe(String(T0 + 200 * 1000));
    const rest = await look({ ...args, since });
    expect(rest).toContain('note number 200.');
    expect(rest).toContain(`note number ${ROWS - 1}.`);
    expect(rest).not.toContain('More follow');
  });
});
