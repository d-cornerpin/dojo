// A summary brought back by meaning is dated and ordered by the newest message it covers, not by when it was written,
// so a late merge of old notes never shows as newer than the message that corrected them.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined }));

import { runMigrations } from '../../db/migrations.js';
import { renderRecallLane, renderRecalledBlock } from '../recall-lane.js';

const AGENT = 'agent-dates';
let tmpDir: string;
const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-summary-dates-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Desk', 'idle')").run(AGENT);
  db().prepare('INSERT INTO messages (id, agent_id, role, lane, content, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('msg-oct', AGENT, 'user', 'owner', 'The venue moved to the pier.', Date.parse('2026-10-20T12:00:00Z'));
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** The recall block for the October message and one summary covering up to `latestAt`, written on 1 November. */
function blockWith(latestAt: string): string {
  db().prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at, created_at)
                VALUES ('sum-venue', ?, 0, 'leaf', 'The venue is the old hall.', 5, ?, ?, '2026-11-01 12:00:00')`)
    .run(AGENT, latestAt, latestAt);
  const render = renderRecallLane({
    agentId: AGENT, includeVault: false, excludeIds: new Set(), alreadyAnsweredAskIds: new Set(),
    msgHits: [{ sourceId: 'msg-oct' }], summaryHits: [{ sourceId: 'sum-venue' }], vaultHits: [],
  });
  return renderRecalledBlock(render!.payload!);
}

describe('a recalled summary is dated by what it covers', () => {
  it('a summary of September written in November comes before an October message, with the September date', () => {
    const block = blockWith('2026-09-05T12:00:00.000Z');
    const summaryLine = block.split('\n').find((l) => l.includes('summary: The venue is the old hall.'))!;
    expect(block.indexOf('summary: The venue is the old hall.')).toBeLessThan(block.indexOf('The venue moved to the pier.'));
    expect(summaryLine).toContain('Sep 5, 2026');
  });

  it('a summary covering messages newer than the message comes after it', () => {
    const block = blockWith('2026-10-25T12:00:00.000Z');
    expect(block.indexOf('summary: The venue is the old hall.')).toBeGreaterThan(block.indexOf('The venue moved to the pier.'));
  });
});
