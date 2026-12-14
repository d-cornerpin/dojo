// A word search lists the conversation above a scheduled job's rows: a run writes nearly the same text every day,
// so without this the job's rows match strongly and push what was actually said down the list. Regex mode is
// untouched: it keeps its newest-first walk.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
vi.mock('../../db/connection.js', () => ({
  getDb: () => mockDb.current!, getDbPath: () => ':memory:', closeDb: () => {},
}));
vi.mock('../embeddings.js', () => ({ generateEmbedding: async () => new Float32Array([1, 0, 0, 0]) }));

import { runMigrations } from '../../db/migrations.js';
import { memoryGrep } from '../retrieval.js';
import { hybridSearch } from '../vector-search.js';

const AGENT = 'agent-main';
// Each case owns rows whose first 8 characters differ, so the order is read by position in the output.
const SCHED = 'aaaa-sched-row';
const OWNER_A = 'bbbb-owner-row';
const ASSIST7 = 'cccc-turn7-row';
const OWNER_B = 'dddd-owner-t3';
const SCHED_ONLY = 'eeee-sched-only';
const SCHED_TWO = 'ffff-sched-two';
const SCHED_THREE = 'gggg-sched-three';
const THREE = 'greenhouse greenhouse greenhouse';
const ONE = 'greenhouse';

beforeAll(() => {
  const db = new Database(':memory:');
  mockDb.current = db;
  runMigrations(db);
  db.prepare("INSERT INTO agents (id, name, status, config, classification) VALUES (?, 'main', 'idle', '{}', 'sensei')").run(AGENT);
  const insert = db.prepare(
    'INSERT INTO messages (id, agent_id, role, lane, content, origin_intent, turn_number) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  insert.run(OWNER_A, AGENT, 'user', 'owner', ONE, null, null);
  insert.run(SCHED, AGENT, 'user', 'events', THREE, 'scheduler', null);
  insert.run(ASSIST7, AGENT, 'assistant', 'owner', THREE, null, 7);
  insert.run(OWNER_B, AGENT, 'user', 'owner', ONE, null, 3);
  insert.run(SCHED_ONLY, AGENT, 'user', 'events', 'orchard fence', 'scheduler', null);
  insert.run(SCHED_TWO, AGENT, 'user', 'events', THREE, 'scheduler', null);
  insert.run(SCHED_THREE, AGENT, 'user', 'events', THREE, 'scheduler', null);
  db.prepare('INSERT INTO turns (agent_id, turn_number, root_kind, answered) VALUES (?, 7, ?, 0)').run(AGENT, 'occurrence');
});

const text = async (pattern: string, mode?: 'full_text' | 'regex'): Promise<string> =>
  memoryGrep(AGENT, { pattern, mode, scope: 'messages' });

const at = (output: string, id: string): number => output.indexOf(`[id=${id.slice(0, 8)}`);

describe('history search ranks scheduled-run text below conversation', () => {
  it('(a) a scheduled row holding the word more often still lists after the owner row', async () => {
    const out = await text('greenhouse');
    expect(at(out, OWNER_A)).toBeGreaterThanOrEqual(0);
    expect(at(out, SCHED)).toBeGreaterThanOrEqual(0);
    expect(at(out, OWNER_A)).toBeLessThan(at(out, SCHED));
  });

  it('(b) an assistant row belonging to a scheduled occurrence turn lists after the owner row', async () => {
    const out = await text('greenhouse');
    expect(at(out, OWNER_B)).toBeGreaterThanOrEqual(0);
    expect(at(out, ASSIST7)).toBeGreaterThanOrEqual(0);
    expect(at(out, OWNER_B)).toBeLessThan(at(out, ASSIST7));
  });

  it('(c) a word only the scheduled row holds is still found', async () => {
    const out = await text('orchard');
    expect(out).toContain(`[id=${SCHED_ONLY.slice(0, 8)}`);
  });

  it('(d) regex mode keeps its newest-first walk: the newest scheduled row comes first', async () => {
    const out = await text('greenhouse', 'regex');
    expect(at(out, SCHED)).toBeGreaterThanOrEqual(0);
    expect(at(out, OWNER_A)).toBeGreaterThanOrEqual(0);
    expect(at(out, SCHED)).toBeLessThan(at(out, OWNER_A));
  });

  it('(e) a hybrid word search with a small limit keeps the owner row, not the scheduled rows', async () => {
    const results = await hybridSearch('greenhouse', AGENT, { limit: 2 });
    expect(results.map((r) => r.sourceId)).toContain(OWNER_A);
  });

  it('(f) a hybrid word search still finds a word only a scheduled row holds', async () => {
    const results = await hybridSearch('orchard', AGENT);
    expect(results.map((r) => r.sourceId)).toContain(SCHED_ONLY);
  });
});
