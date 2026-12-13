// A long engine notice in the EVENTS list ends with a plain mark saying it was cut, inside the lane's width;
// a short one is shown whole with no mark.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  setLogLevel: vi.fn(), setLogBroadcast: vi.fn(), readLogEntries: () => [],
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { assembleContext } from '../assembler.js';

const AGENT = 'worker';
const MARK = '[cut short]';

beforeEach(() => {
  const db = new Database(':memory:');
  mockDb.current = db;
  runMigrations();
  db.pragma('foreign_keys = ON');
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')").run();
  db.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 40000, 1)`).run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config, classification) VALUES (?, 'Worker', 'm', 'idle', '{}', 'sensei')").run(AGENT);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

/** The EVENTS bullet that carries `start`, as the assembled context shows it. */
async function bulletFor(start: string): Promise<string> {
  const ctx = await assembleContext(AGENT, 'm');
  const line = (ctx.eventsLane ?? '').split('\n').find((l) => l.startsWith('• ') && l.includes(start));
  if (!line) throw new Error('no EVENTS bullet carries the notice');
  return line;
}

const gistOf = (bullet: string): string => bullet.slice(bullet.indexOf('] ', bullet.indexOf('][')) + 2);

describe('an engine notice in the EVENTS list', () => {
  it('a notice longer than the lane width ends with the mark, and the shown text stays inside the width', async () => {
    const notice = `Long notice start. ${'Check every ledger line and report each wrong one. '.repeat(20)}`;
    insertMessage({ id: 'engine-long', agentId: AGENT, role: 'user', lane: 'events', content: `[Engine event: audit] ${notice}`, originIntent: 'completion_report' });
    const gist = gistOf(await bulletFor('Long notice start.'));
    expect(gist.endsWith(MARK)).toBe(true);
    expect(gist.length).toBeLessThanOrEqual(400);
  });

  it('a notice that fits is shown whole with no mark', async () => {
    const notice = 'Short notice: send the owner one line about the audit, then stop and wait for his answer here.';
    insertMessage({ id: 'engine-short', agentId: AGENT, role: 'user', lane: 'events', content: `[Engine event: audit] ${notice}`, originIntent: 'completion_report' });
    const gist = gistOf(await bulletFor('Short notice:'));
    expect(gist).toBe(notice);
    expect(gist).not.toContain(MARK);
  });
});
