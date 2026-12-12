// A long pasted message is findable by meaning anywhere in it: a message over the char cap is stored as
// overlapping windows, one row each, every row previewing its own window.
//
// The embedding backend is a stubbed `fetch` that answers by content; nothing leaves the process.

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
import { insertMessage } from '../message-store.js';
import { storeEmbedding, refreshEmbedding, getEmbeddingStatus } from '../embeddings.js';
import { vectorSearch } from '../vector-search.js';

const AGENT = 'agent-sw';

/** A 20,000-character message in three letter regions; ZEBRAFISH sits at character 15,000, inside the third
 *  window (13,000 to 20,000) and outside the first two. */
function longContent(): string {
  return 'A'.repeat(6500) + 'B'.repeat(6500) + 'C'.repeat(2000) + 'ZEBRAFISH' + 'C'.repeat(4991);
}

/** A 20,000-character message whose ZEBRAFISH sits at 13,000, inside the overlap of windows two and three:
 *  TWO of its vectors carry the word, the others do not. */
function zebraContent(): string {
  return 'A'.repeat(6500) + 'B'.repeat(6500) + 'ZEBRAFISH' + 'C'.repeat(6991);
}

/** 1-based call number the stub answers with a 500, or null for none. */
let failCall: number | null = null;
let calls = 0;
let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-emb-long-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  calls = 0;
  failCall = null;
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    calls++;
    if (failCall === calls) {
      return { ok: false, status: 500, json: async () => ({}), text: async () => 'internal error' } as unknown as Response;
    }
    const prompt = JSON.parse(init.body).prompt as string;
    const embedding = prompt.includes('ZEBRAFISH') ? [1, 0, 0, 0] : [0, 1, 0, 0];
    return { ok: true, status: 200, json: async () => ({ embedding }), text: async () => '' } as unknown as Response;
  });
  const db = mockDb.current;
  db.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Sw', 'idle')").run(AGENT);
  db.prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)")
    .run(JSON.stringify({ provider: 'ollama', model: 'test-embedder' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const db = (): Database.Database => mockDb.current!;
const rowsFor = (sourceType: string, sourceId: string): Array<{ content_preview: string; embedding: Buffer }> =>
  db().prepare('SELECT content_preview, embedding FROM embeddings WHERE source_type = ? AND source_id = ? ORDER BY rowid')
    .all(sourceType, sourceId) as Array<{ content_preview: string; embedding: Buffer }>;
/** The first dimension of a stored vector, read back as the embedder wrote it. */
const firstDim = (blob: Buffer): number => new Float32Array(new Uint8Array(blob).buffer)[0];

describe('a long message is found by its middle', () => {
  it('a 20,000-character message is stored as three windows, the word-bearing one among them', async () => {
    const m = insertMessage({ agentId: AGENT, role: 'user', content: longContent() });
    await storeEmbedding('message', m.id, AGENT, longContent());
    const rows = rowsFor('message', m.id);
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => firstDim(r.embedding) === 1)).toHaveLength(1);
  });

  it('each row previews its own window, not the whole message', async () => {
    const m = insertMessage({ agentId: AGENT, role: 'user', content: longContent() });
    await storeEmbedding('message', m.id, AGENT, longContent());
    const previews = rowsFor('message', m.id).map((r) => r.content_preview);
    expect(previews).toHaveLength(3);
    expect(previews.every((p) => p.length === 200)).toBe(true);
    expect(previews[0].startsWith('A')).toBe(true);
    expect(previews[1].startsWith('B')).toBe(true);
    expect(previews[2].startsWith('C')).toBe(true);
  });

  it('a 300-character message has exactly one row', async () => {
    const content = 'a'.repeat(300);
    const m = insertMessage({ agentId: AGENT, role: 'user', content });
    await storeEmbedding('message', m.id, AGENT, content);
    expect(rowsFor('message', m.id)).toHaveLength(1);
  });

  it('a 20,000-character summary has exactly one row', async () => {
    db().prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at)
                  VALUES ('sum-long', ?, 0, 'condensed', ?, 100, 'now', 'now')`).run(AGENT, longContent());
    await storeEmbedding('summary', 'sum-long', AGENT, longContent());
    expect(rowsFor('summary', 'sum-long')).toHaveLength(1);
  });

  it('when the embedder fails the second call, the long message has no row', async () => {
    failCall = 2;
    const m = insertMessage({ agentId: AGENT, role: 'user', content: longContent() });
    await storeEmbedding('message', m.id, AGENT, longContent());
    expect(rowsFor('message', m.id)).toHaveLength(0);
  });

  it('a refresh replaces the windows with one row for the new text', async () => {
    const m = insertMessage({ agentId: AGENT, role: 'user', content: longContent() });
    await storeEmbedding('message', m.id, AGENT, longContent());
    expect(rowsFor('message', m.id)).toHaveLength(3);
    refreshEmbedding('message', m.id, AGENT, 'a'.repeat(300));
    await vi.waitFor(() => expect(rowsFor('message', m.id)).toHaveLength(1));
  });

  it('the status counts the long message once, not once per window', async () => {
    const m = insertMessage({ agentId: AGENT, role: 'user', content: longContent() });
    await storeEmbedding('message', m.id, AGENT, longContent());
    expect(getEmbeddingStatus().embedded).toBe(1);
  });

  it('a question vector matching only the word-bearing windows finds the long message exactly once', async () => {
    const m = insertMessage({ agentId: AGENT, role: 'user', content: zebraContent() });
    await storeEmbedding('message', m.id, AGENT, zebraContent());
    const hits = await vectorSearch('ZEBRAFISH', AGENT, {
      queryEmbedding: new Float32Array([1, 0, 0, 0]),
      sourceType: 'message',
    });
    expect(hits.filter((h) => h.sourceId === m.id)).toHaveLength(1);
  });

  it('the preview of that one hit is the start of a window that holds the word', async () => {
    const m = insertMessage({ agentId: AGENT, role: 'user', content: zebraContent() });
    await storeEmbedding('message', m.id, AGENT, zebraContent());
    const hits = await vectorSearch('ZEBRAFISH', AGENT, {
      queryEmbedding: new Float32Array([1, 0, 0, 0]),
      sourceType: 'message',
    });
    expect(hits[0].preview.startsWith('ZEBRAFISH')).toBe(true);
  });

  it('two different short messages that both match are both listed', async () => {
    const one = insertMessage({ agentId: AGENT, role: 'user', content: 'a ZEBRAFISH note for one' });
    const two = insertMessage({ agentId: AGENT, role: 'user', content: 'another ZEBRAFISH note for two' });
    await storeEmbedding('message', one.id, AGENT, 'a ZEBRAFISH note for one');
    await storeEmbedding('message', two.id, AGENT, 'another ZEBRAFISH note for two');
    const hits = await vectorSearch('ZEBRAFISH', AGENT, {
      queryEmbedding: new Float32Array([1, 0, 0, 0]),
      sourceType: 'message',
    });
    expect(hits.map((h) => h.sourceId)).toContain(one.id);
    expect(hits.map((h) => h.sourceId)).toContain(two.id);
  });
});