// The owner's forensic search-and-delete must reach the copies inside UNREAD archive rows: when he
// deletes a wrong or private fact, the Dreamer must not learn it again from a `vault_conversations`
// row it has not distilled yet, and recall must not bring it back from those copies. The stored
// `messages` table is never touched by the archive functions: only the copy inside an unread row.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));
vi.mock('../../../memory/embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  isEmbeddingBackendUnavailable: () => false,
  warnEmbeddingBackendAbsentOnce: () => { /* not exercised */ },
  queueEmbedding: () => { /* not exercised */ },
  storeEmbedding: async () => { /* not exercised */ },
  refreshEmbedding: () => { /* not exercised */ },
  getEmbeddingStatus: () => ({}),
}));
vi.mock('../../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../memory/summarize.js', () => ({
  generateSummary: async () => ({ ok: true, text: 'A model summary of those rows.', tokenCount: 7 }),
}));

import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { findUnreadArchiveMessages, removeArchiveMessage, getUnfiledArchivesForAgent, markConversationProcessed } from '../../../vault/store.js';
import { memoryRouter } from '../memory.js';

const AGENT = 'agent-forensic-delete';
const GATE = 'The gate code is 4471.';
const QUOTED = 'He said "open the gate" twice.';
const A = 'archive-a';
const B = 'archive-b';
const db = (): Database.Database => mockDb.current!;

interface ArchiveRow {
  messages: string;
  message_count: number;
  token_count: number;
  is_processed: number;
  latest_rowid: number;
}
const archiveRow = (id: string): ArchiveRow =>
  db().prepare('SELECT messages, message_count, token_count, is_processed, latest_rowid FROM vault_conversations WHERE id = ?')
    .get(id) as ArchiveRow;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO agents (id, name, status, config) VALUES (?, 'Helper', 'idle', '{}')").run(AGENT);
  // Archive A: unread, three messages, the second of which says the gate code sentence.
  db().prepare(`INSERT INTO vault_conversations (id, agent_id, messages, message_count, token_count, earliest_at, latest_at, is_processed, latest_rowid)
                VALUES (?, ?, ?, ?, ?, '2026-12-01 00:00:00', '2026-12-01 01:00:00', 0, 17)`)
    .run(A, AGENT, JSON.stringify([
      { id: 'a-m1', role: 'user', content: QUOTED, tokenCount: 10 },
      { id: 'a-m2', role: 'assistant', content: GATE, tokenCount: 10 },
      { id: 'a-m3', role: 'user', content: 'The plan was to leave early.', tokenCount: 10 },
    ]), 3, 30);
  // Archive B: READ (is_processed = 1), holding the same sentence.
  db().prepare(`INSERT INTO vault_conversations (id, agent_id, messages, message_count, token_count, earliest_at, latest_at, is_processed, latest_rowid)
                VALUES (?, ?, ?, ?, ?, '2026-12-01 00:00:00', '2026-12-01 01:00:00', 1, 9)`)
    .run(B, AGENT, JSON.stringify([{ id: 'b-m1', role: 'user', content: GATE, tokenCount: 10 }]), 1, 10);
  // One row in the stored `messages` table with the same sentence: never touched.
  insertMessage({ agentId: AGENT, role: 'user', content: GATE });
});
afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

describe('the owner\'s forensic delete reaches the copies in unread archives', () => {
  it('finds the gate code sentence in the one unread archive, and only there', () => {
    const found = findUnreadArchiveMessages('gate code is 4471', 50);
    expect(found).toHaveLength(1);
    expect(found[0].archiveId).toBe(A);
    expect(found[0].messageId).toBe('a-m2');
    expect(found[0].content).toBe(GATE);
  });

  it('the match does not regard capitals', () => {
    const found = findUnreadArchiveMessages('GATE CODE', 50);
    expect(found).toHaveLength(1);
    expect(found[0].archiveId).toBe(A);
    expect(found[0].messageId).toBe('a-m2');
  });

  it('a query holding double quotes is found: the SQL pre-filter uses the longest piece without them', () => {
    const found = findUnreadArchiveMessages('said "open the gate"', 50);
    expect(found).toHaveLength(1);
    expect(found[0].archiveId).toBe(A);
    expect(found[0].messageId).toBe('a-m1');
    expect(found[0].content).toBe(QUOTED);
  });

  it('newer archives that only look like a match do not use up the limit', () => {
    db().prepare('UPDATE vault_conversations SET messages = ? WHERE id = ?')
      .run(JSON.stringify([{ id: 'a-m1', role: 'user', content: 'The code "4471" opens it.', tokenCount: 10 }]), A);
    for (const n of [1, 2, 3]) {
      db().prepare(`INSERT INTO vault_conversations (id, agent_id, messages, message_count, token_count, earliest_at, latest_at, is_processed, latest_rowid, created_at)
                    VALUES (?, ?, ?, 1, 10, '2026-12-02 00:00:00', '2026-12-02 01:00:00', 0, ?, ?)`)
        .run(`archive-n${n}`, AGENT, JSON.stringify([{ id: `n${n}-m1`, role: 'user', content: 'He said code twice.', tokenCount: 10 }]), 20 + n, `2099-01-0${n} 00:00:00`);
    }
    const found = findUnreadArchiveMessages('code "4471"', 2);
    expect(found).toHaveLength(1);
    expect(found[0].archiveId).toBe(A);
    expect(found[0].messageId).toBe('a-m1');
  });

  it('removing one message leaves the rest of the archive readable by the Dreamer', () => {
    expect(removeArchiveMessage(A, 'a-m2')).toBe(true);
    const row = archiveRow(A);
    expect((JSON.parse(row.messages) as Array<{ id: string }>).map((m) => m.id)).toEqual(['a-m1', 'a-m3']);
    expect(row.message_count).toBe(2);
    expect(row.token_count).toBe(20);
    expect(row.is_processed).toBe(0);
    expect(row.latest_rowid).toBe(17);
  });

  it('removing the last message empties the archive the way a discard does, and keeps the high-water mark', () => {
    expect(removeArchiveMessage(A, 'a-m2')).toBe(true);
    expect(removeArchiveMessage(A, 'a-m1')).toBe(true);
    expect(removeArchiveMessage(A, 'a-m3')).toBe(true);
    const row = archiveRow(A);
    expect(JSON.parse(row.messages)).toEqual([]);
    expect(row.message_count).toBe(0);
    expect(row.is_processed).toBe(1);
    expect(row.latest_rowid).toBe(17);
  });

  it('a read archive is never touched: removal into it is refused and leaves it unchanged', () => {
    const before = archiveRow(B);
    expect(removeArchiveMessage(B, 'b-m1')).toBe(false);
    expect(archiveRow(B)).toEqual(before);
  });

  it('the stored messages table is never touched by any of it', () => {
    expect(findUnreadArchiveMessages('gate code is 4471', 50)).toHaveLength(1);
    removeArchiveMessage(A, 'a-m2');
    removeArchiveMessage(A, 'a-m1');
    removeArchiveMessage(A, 'a-m3');
    removeArchiveMessage(B, 'b-m1');
    const rows = db().prepare('SELECT content FROM messages WHERE agent_id = ?').all(AGENT) as Array<{ content: string }>;
    expect(rows.map((r) => r.content)).toContain(GATE);
  });
});

// The same behaviour through the owner's real entry point: the dashboard's Forensic tab drives the
// router, so the search must list the unread-archive copies and the purge must remove them.
async function call(method: string, path: string, body?: unknown): Promise<Response> {
  return await memoryRouter.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as Response;
}
interface SearchBody {
  ok: boolean;
  data: { total: number; hits: Array<{ kind: string; id: string; title: string | null; preview: string; agentId: string | null }> };
}
interface PurgeBody {
  ok: boolean;
  data: { deleted: number; total: number; results: Array<{ kind: string; id: string; deleted: boolean; error?: string }> };
}
const search = (q: string): Promise<SearchBody> =>
  call('GET', `/forensic-search?q=${encodeURIComponent(q)}`).then((r) => r.json() as Promise<SearchBody>);
const purge = (kind: string, id: string): Promise<PurgeBody> =>
  call('POST', '/forensic-purge', { items: [{ kind, id }] }).then((r) => r.json() as Promise<PurgeBody>);

describe('the forensic routes carry the owner\'s delete into the unread archive copies', () => {
  it('the search for the gate code sentence lists exactly one archive hit, and the read archive gives none', async () => {
    const body = await search('gate code is 4471');
    expect(body.ok).toBe(true);
    const archiveHits = body.data.hits.filter((h) => h.kind === 'archive');
    expect(archiveHits).toHaveLength(1);
    expect(archiveHits[0].id).toBe(`${A}:a-m2`);
    expect(archiveHits[0].agentId).toBe(AGENT);
    expect(archiveHits[0].title).toBe('Not yet read by the Dreamer');
    expect(archiveHits[0].preview).toContain('gate code is 4471');
  });

  it('a search text holding a double quote still finds its archive message', async () => {
    const body = await search('said "open the gate"');
    const archiveHits = body.data.hits.filter((h) => h.kind === 'archive');
    expect(archiveHits).toHaveLength(1);
    expect(archiveHits[0].id).toBe(`${A}:a-m1`);
  });

  it('purging the archive hit takes the copy: one message fewer, a lower count, the same high-water mark', async () => {
    const body = await purge('archive', `${A}:a-m2`);
    expect(body.ok).toBe(true);
    expect(body.data.deleted).toBe(1);
    expect(body.data.results[0].deleted).toBe(true);
    const row = archiveRow(A);
    expect((JSON.parse(row.messages) as Array<{ id: string }>).map((m) => m.id)).toEqual(['a-m1', 'a-m3']);
    expect(row.message_count).toBe(2);
    expect(row.latest_rowid).toBe(17);
  });

  it('the purge leaves the stored messages row and the unread queue honest', async () => {
    await purge('archive', `${A}:a-m2`);
    const rows = db().prepare('SELECT content FROM messages WHERE agent_id = ?').all(AGENT) as Array<{ content: string }>;
    expect(rows.map((r) => r.content)).toContain(GATE);
    const unfiled = getUnfiledArchivesForAgent(AGENT);
    expect(unfiled.some((a) => a.messages.includes(GATE))).toBe(false);
  });

  it('a hit whose archive was marked read in the meantime is refused with the reason', async () => {
    const found = await search('gate code is 4471');
    expect(found.data.hits.filter((h) => h.kind === 'archive')).toHaveLength(1);
    markConversationProcessed(A);
    const body = await purge('archive', `${A}:a-m2`);
    expect(body.data.deleted).toBe(0);
    expect(body.data.results[0].deleted).toBe(false);
    expect(body.data.results[0].error).toBe('already read or gone');
  });

  it('purging the last message of an archive empties it and marks it processed', async () => {
    for (const messageId of ['a-m1', 'a-m2', 'a-m3']) {
      const body = await purge('archive', `${A}:${messageId}`);
      expect(body.data.deleted).toBe(1);
    }
    const row = archiveRow(A);
    expect(JSON.parse(row.messages)).toEqual([]);
    expect(row.message_count).toBe(0);
    expect(row.is_processed).toBe(1);
    expect(row.latest_rowid).toBe(17);
  });
});