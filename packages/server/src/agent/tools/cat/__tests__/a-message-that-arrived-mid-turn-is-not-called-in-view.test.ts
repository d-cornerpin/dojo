// A message that arrived after the turn picked up is not in the agent's view, so history_search never calls it in view.

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const AGENT = 'agent-view';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'search-midturn-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../../../db/connection.js');
const migrations = await import('../../../../db/migrations.js');
const { executeTool, toolResultOf } = await import('../../index.js');
const { openTurnContext, endTurnContext } = await import('../../../turn-context.js');
const { turnBoundary } = await import('../../../turn-state.js');

let oldRowId = '';
let newRowId = '';
let newSeq = 0;

beforeAll(() => {
  migrations.runMigrations();
  const db = connection.getDb();
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, ?, 'idle', '{}', 'sensei')").run(AGENT, AGENT);
  const row = db.prepare("INSERT INTO messages (seq, id, agent_id, role, lane, content) VALUES (?, ?, ?, 'user', 'owner', ?)");
  db.transaction(() => {
    row.run(1, 'm-old-boiler', AGENT, 'The boiler was installed in 2019.');
    row.run(2, 'm-new-boiler', AGENT, 'The boiler quote is nine hundred.');
  })();
  oldRowId = 'm-old-boiler';
  newRowId = 'm-new-boiler';
  const stored = db.prepare('SELECT seq FROM messages WHERE id = ?').get(newRowId) as { seq: number };
  newSeq = stored.seq;
});

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

beforeEach(() => { endTurnContext(AGENT); });
afterAll(() => { turnBoundary.delete(AGENT); });

/** The one search line printed for a hit id, or null when no line names it. */
function lineFor(content: string, id: string): string | undefined {
  return content.split('\n').find((line) => line.startsWith(`[id=${id.slice(0, 8)} `));
}

describe('a message that arrived after the turn picked up', () => {
  async function search(): Promise<string> {
    const ctx = openTurnContext(AGENT);
    ctx.viewFromSeq = 1;
    turnBoundary.set(AGENT, 1);
    try {
      const outcome = await executeTool(AGENT, { id: 'c1', name: 'history_search', arguments: { pattern: 'boiler', scope: 'messages' } });
      return toolResultOf(outcome).content;
    } finally {
      endTurnContext(AGENT);
      turnBoundary.delete(AGENT);
    }
  }

  it('is printed with its text, not called in view', async () => {
    const content = await search();
    expect(lineFor(content, newRowId)).not.toContain('already in view');
    expect(content).toContain('nine hundred');
  });

  it('leaves the row picked up with the turn reported in view', async () => {
    const content = await search();
    expect(lineFor(content, oldRowId)).toContain('already in view in your conversation; not repeated here.');
  });
});
