// A hit history_search already printed in this turn's view says so in one line instead of repeating the text.

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const AGENT = 'agent-view';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'search-in-view-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../../../db/connection.js');
const migrations = await import('../../../../db/migrations.js');
const { executeTool, toolResultOf } = await import('../../index.js');
const { openTurnContext, endTurnContext } = await import('../../../turn-context.js');
const { memoryGrep } = await import('../../../../memory/retrieval.js');

let oldRowId = '';
let newRowId = '';
let engineRowId = '';
let newSeq = 0;

beforeAll(() => {
  migrations.runMigrations();
  const db = connection.getDb();
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, ?, 'idle', '{}', 'sensei')").run(AGENT, AGENT);
  const row = db.prepare("INSERT INTO messages (seq, id, agent_id, role, lane, content) VALUES (?, ?, ?, 'user', 'owner', ?)");
  const eventsRow = db.prepare("INSERT INTO messages (seq, id, agent_id, role, lane, content) VALUES (?, ?, ?, 'user', 'events', ?)");
  db.transaction(() => {
    row.run(1, 'm-old-boiler', AGENT, 'The boiler was installed in 2019.');
    row.run(2, 'm-new-boiler', AGENT, 'The boiler quote is nine hundred.');
    eventsRow.run(4, 'm-engine-quimby', AGENT, 'The quimby valve is scheduled.');
  })();
  oldRowId = 'm-old-boiler';
  newRowId = 'm-new-boiler';
  engineRowId = 'm-engine-quimby';
  const stored = db.prepare('SELECT seq FROM messages WHERE id = ?').get(newRowId) as { seq: number };
  newSeq = stored.seq;
});

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

beforeEach(() => { endTurnContext(AGENT); });

/** The one search line printed for a hit id, or null when no line names it. */
function lineFor(content: string, id: string): string | undefined {
  return content.split('\n').find((line) => line.startsWith(`[id=${id.slice(0, 8)} `));
}

describe('a search hit that is already in view', () => {
  it('is not repeated in the full-text arm', async () => {
    const ctx = openTurnContext(AGENT);
    ctx.viewFromSeq = newSeq;
    try {
      const outcome = await executeTool(AGENT, { id: 'c1', name: 'history_search', arguments: { pattern: 'boiler', scope: 'messages' } });
      const content = toolResultOf(outcome).content;
      expect(lineFor(content, newRowId)).toContain('already in view in your conversation; not repeated here.');
      expect(content).not.toContain('nine hundred');
      expect(content).toContain('installed in 2019');
    } finally {
      endTurnContext(AGENT);
    }
  });

  it('is not repeated in the exact-phrase arm', async () => {
    const ctx = openTurnContext(AGENT);
    ctx.viewFromSeq = newSeq;
    try {
      const outcome = await executeTool(AGENT, { id: 'c2', name: 'history_search', arguments: { pattern: 'boiler', mode: 'regex', scope: 'messages' } });
      const content = toolResultOf(outcome).content;
      expect(lineFor(content, newRowId)).toContain('already in view in your conversation; not repeated here.');
      expect(content).not.toContain('nine hundred');
      expect(content).toContain('installed in 2019');
    } finally {
      endTurnContext(AGENT);
    }
  });

  it('still prints a tool result, which the view may show only as a stub', async () => {
    const block = [{ type: 'tool_result', tool_use_id: 'call-t', content: 'The thermostat reads nineteen degrees.' }];
    connection.getDb().prepare("INSERT INTO messages (seq, id, agent_id, role, lane, content) VALUES (3, 'm-tool-thermo', ?, 'tool', 'owner', ?)")
      .run(AGENT, JSON.stringify(block));
    const ctx = openTurnContext(AGENT);
    ctx.viewFromSeq = newSeq;
    try {
      const outcome = await executeTool(AGENT, { id: 'c6', name: 'history_search', arguments: { pattern: 'thermostat', scope: 'messages' } });
      const line = lineFor(toolResultOf(outcome).content, 'm-tool-thermo');
      expect(line).toContain('thermostat');
      expect(line).not.toContain('already in view');
    } finally {
      endTurnContext(AGENT);
    }
  });

  it('still counts in the header', async () => {
    const ctx = openTurnContext(AGENT);
    ctx.viewFromSeq = newSeq;
    try {
      const outcome = await executeTool(AGENT, { id: 'c3', name: 'history_search', arguments: { pattern: 'boiler', scope: 'messages' } });
      expect(toolResultOf(outcome).content).toContain('=== RAW MESSAGES (2 results');
    } finally {
      endTurnContext(AGENT);
    }
  });

  it('prints both texts when the search has no view of its own', async () => {
    const content = await memoryGrep(AGENT, { pattern: 'boiler', scope: 'messages' });
    expect(content).toContain('nine hundred');
    expect(content).toContain('installed in 2019');
    expect(content).not.toContain('already in view');
  });

  it('prints both texts with no turn context open', async () => {
    const outcome = await executeTool(AGENT, { id: 'c5', name: 'history_search', arguments: { pattern: 'boiler', scope: 'messages' } });
    const content = toolResultOf(outcome).content;
    expect(content).toContain('nine hundred');
    expect(content).toContain('installed in 2019');
    expect(content).not.toContain('already in view');
  });

  it('prints a snippet for an engine notice the view holds only as a gist', async () => {
    const ctx = openTurnContext(AGENT);
    ctx.viewFromSeq = newSeq;
    try {
      const outcome = await executeTool(AGENT, { id: 'c6', name: 'history_search', arguments: { pattern: 'quimby', scope: 'messages' } });
      const content = toolResultOf(outcome).content;
      expect(lineFor(content, engineRowId)).toContain('valve is scheduled');
      expect(content).not.toContain('already in view');
    } finally {
      endTurnContext(AGENT);
    }
  });
});