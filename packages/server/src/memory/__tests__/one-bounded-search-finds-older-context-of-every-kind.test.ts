// ════════════════════════════════════════════════════════════════════════════════════════
// WHAT A PERSON WROTE IS WHAT GETS A VECTOR.
//
//  1. A mail is embedded as the sender's words (From/Subject/snippet), not the notice framing
//     around them, so two mails are no longer the same vector.
//  2. The 20-character floor still lets a row through when the anchored text is short but the
//     row itself is long: a row that never gets a vector would be picked again on every run.
//  3. Many questions at once are scored against ONE walk of the stored vectors, and each question
//     gets a list of its own per kind of source.
//  4. One retrieval finds an old message, a summary and a vault memory that relate to a text.
//  5. A message backlog drains backwards, so new inbound is never stuck behind thousands of old rows.
//
// The embedding backend is a word stub over a stubbed `fetch`; nothing leaves the process.
// ════════════════════════════════════════════════════════════════════════════════════════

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
// Counted, not replaced: one search must walk the table once however many questions it answers.
vi.mock('../search-bounds.js', async (orig) => {
  const m = await orig<typeof import('../search-bounds.js')>();
  return { ...m, boundedRecencyScan: vi.fn(m.boundedRecencyScan) };
});

import { runMigrations, migrationFileNames } from '../../db/migrations.js';
import { runBackfill } from '../backfill.js';
import { insertMessage } from '../message-store.js';
import { inboundIMessageText, mailNoticeContent } from '../../tools/inbound-fences.js';
import { boundedRecencyScan, embeddingScopeWindow } from '../search-bounds.js';
import { vectorSearch, vectorSearchMany } from '../vector-search.js';
import { generateEmbedding } from '../embeddings.js';
import { retrieveByMeaning, renderRecallLane, renderRecalledBlock } from '../recall-lane.js';
import { createEntry } from '../../vault/store.js';

/** The word stub: one number per word, 1 when the embedded text holds the word, else 0. */
const WORDS = ['permit', 'shoot', 'campaign', 'march', 'booking', 'talent', 'dentist', 'hoa', 'fence', 'lawyer'];
const AGENT = 'agent-words';
const MODEL = 'ollama:word-stub';

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-words-'));
  mockDb.current = new Database(path.join(tmpDir, 'dojo.db'));
  mockDb.current.pragma('foreign_keys = ON');
  runMigrations();
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const text = String(JSON.parse(init.body).prompt).toLowerCase();
    const embedding = WORDS.map((w) => (text.includes(w) ? 1 : 0)).concat(0.01);
    return { ok: true, status: 200, json: async () => ({ embedding }), text: async () => '' } as unknown as Response;
  });
  const db = mockDb.current;
  db.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Desk', 'idle')").run(AGENT);
  db.prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)")
    .run(JSON.stringify({ provider: 'ollama', model: 'word-stub' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockDb.current?.close();
  mockDb.current = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const db = (): Database.Database => mockDb.current!;

const vectorOf = (sourceId: string): Float32Array | undefined => {
  const row = db().prepare('SELECT embedding FROM embeddings WHERE source_id = ?').get(sourceId) as { embedding: Buffer } | undefined;
  return row ? new Float32Array(row.embedding.buffer, row.embedding.byteOffset, row.embedding.length / 4) : undefined;
};

describe('the scheduled drain embeds what a person wrote', () => {
  it('a mail row is embedded as the sender\'s words, not the notice around them', async () => {
    const msg = insertMessage({
      agentId: AGENT, role: 'user', channel: 'email', senderId: 'office@example.com',
      content: '[SOURCE: GMAIL NOTIFICATION] ' + 'A notice sentence about a dentist. '.repeat(5),
      inboundMeta: JSON.stringify({ channel: 'email', sender: 'office@example.com', emailSubject: 'Film permit', emailSnippet: 'The permit for the shoot is for 20 March.' }),
    });
    await runBackfill();
    const row = db().prepare('SELECT content_preview FROM embeddings WHERE source_id = ?').get(msg.id) as { content_preview: string } | undefined;
    expect(row).toBeDefined();
    expect(row!.content_preview.startsWith('From: office@example.com')).toBe(true);
    const vec = vectorOf(msg.id);
    expect(vec![WORDS.indexOf('permit')]).toBe(1);
    expect(vec![WORDS.indexOf('dentist')]).toBe(0);
  });

  it('a contact whose own words are short still gets a row (the floor)', async () => {
    const msg = insertMessage({
      agentId: AGENT, role: 'user', channel: 'imessage', senderId: 'a contact',
      content: inboundIMessageText(false, 'a contact', 'ok'),
    });
    await runBackfill();
    expect(db().prepare('SELECT 1 AS one FROM embeddings WHERE source_id = ?').get(msg.id)).toBeDefined();
  });
});

describe('the upgrade of a box that predates the raise record', () => {
  const FILE = '924_proactive_agent.sql';

  /** A lived-in box as the chain left it just before this file, with this file's own set-up. */
  const boxBefore = (): void => {
    mockDb.current?.close();
    mockDb.current = new Database(path.join(tmpDir, 'dojo-before-924.db'));
    mockDb.current.pragma('foreign_keys = ON');
    mockDb.current.exec("CREATE TABLE _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
    const owed = migrationFileNames().filter((f) => f >= FILE);
    for (const f of owed) mockDb.current.prepare('INSERT INTO _migrations (name) VALUES (?)').run(f);
    runMigrations();
    for (const f of owed) mockDb.current.prepare('DELETE FROM _migrations WHERE name = ?').run(f);
    db().prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Desk', 'idle')").run(AGENT);
    db().prepare("INSERT INTO config (key, value) VALUES ('embedding_config', ?)")
      .run(JSON.stringify({ provider: 'ollama', model: 'word-stub' }));
  };

  /** A vector stored by hand: what an older version left beside a mail row. */
  const plantOld = (sourceId: string): void => {
    db().prepare(`INSERT INTO embeddings (id, source_type, source_id, agent_id, content_preview, embedding, dimensions, embedding_model, created_at)
                  VALUES (?, 'message', ?, ?, 'OLD FRAMING', ?, ?, ?, datetime('now'))`)
      .run(`emb-old-${sourceId}`, sourceId, AGENT, Buffer.from(new Float32Array(WORDS.length + 1).buffer), WORDS.length + 1, MODEL);
  };

  const previewsOf = (sourceId: string): string[] =>
    (db().prepare('SELECT content_preview AS p FROM embeddings WHERE source_type = ? AND source_id = ?')
      .all('message', sourceId) as Array<{ p: string }>).map((r) => r.p);

  it('a mail is re-embedded by its words, and the box gains the raise record', async () => {
    boxBefore();

    const now = insertMessage({
      agentId: AGENT, role: 'user', channel: 'email', senderId: 'office@example.com',
      content: '[SOURCE: GMAIL NOTIFICATION] ' + 'A notice sentence about a dentist. '.repeat(5),
      inboundMeta: JSON.stringify({ channel: 'email', sender: 'office@example.com', emailSubject: 'Film permit', emailSnippet: 'The permit for the shoot is for 20 March.' }),
    });
    plantOld(now.id);

    // A mail as an older version stored it: the notice with its own `Preview:` line, and a routing
    // record carrying no snippet, so the words to embed are the ones that line holds.
    const before = insertMessage({
      agentId: AGENT, role: 'user', channel: 'email', senderId: 'office@example.com',
      content: mailNoticeContent({
        provider: 'GMAIL', accountSuffix: 'work', account: 'desk@example.com', ownerName: 'Owner',
        kind: 'agent', fromAddr: 'office@example.com', from: 'office@example.com', subject: 'Film permit',
        date: '2026-03-01', snippet: 'The permit for the shoot is for 20 March.',
        messageId: '<old-one@example.com>', directToAgent: true, toolHint: 'gmail_read',
      }),
      inboundMeta: JSON.stringify({ channel: 'email', sender: 'office@example.com', emailSubject: 'Film permit' }),
    });
    plantOld(before.id);

    runMigrations();
    await runBackfill();

    expect(previewsOf(now.id)).toHaveLength(1);
    expect(previewsOf(now.id)[0].startsWith('From:')).toBe(true);
    expect(previewsOf(before.id)).toHaveLength(1);
    expect(previewsOf(before.id)[0]).toContain('20 March');

    expect(db().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'raises'").get()).toBeTruthy();
    const vaultCols = (db().prepare('PRAGMA table_info(vault_entries)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(vaultCols).toContain('looked_at');
    const vaultIdx = (db().prepare('PRAGMA index_list(vault_entries)').all() as Array<{ name: string }>).map((i) => i.name);
    expect(vaultIdx).toContain('idx_vault_agent_created');
  });
});

describe('the drain embeds the newest message first', () => {
  it('a message past the per-run cap still gets a vector on the next run', async () => {
    const ids: string[] = [];
    for (let i = 1; i <= 501; i++) {
      ids.push(insertMessage({
        agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner',
        content: `Backlog row ${i}: the permit for the spring shoot is for the twentieth of March.`,
      }).id);
      db().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(Date.now() - (501 - i) * 1000, ids[i - 1]);
    }

    await runBackfill();

    expect(db().prepare('SELECT 1 AS one FROM embeddings WHERE source_id = ?').get(ids[ids.length - 1])).toBeDefined();
  });
});

describe('the drain re-embeds a raise topic under the model in use', () => {
  const addRaise = (id: string, topic: string): void =>
    db().prepare("INSERT INTO raises (id, agent_id, topic, state) VALUES (?, ?, ?, 'told')").run(id, AGENT, topic);

  it('a raise with no vector of the current model gets one', async () => {
    addRaise('raise-permit', 'The film permit for the campaign shoot');
    await runBackfill();
    const rows = db().prepare('SELECT embedding_model AS m FROM embeddings WHERE source_type = ? AND source_id = ?')
      .all('raise', 'raise-permit') as Array<{ m: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0].m).toBe(MODEL);
  });

  it('a topic under the floor is never picked, and the run does not count it', async () => {
    addRaise('raise-short', 'short');
    const result = await runBackfill();
    expect(db().prepare('SELECT 1 AS one FROM embeddings WHERE source_type = ? AND source_id = ?')
      .get('raise', 'raise-short')).toBeUndefined();
    expect(result.total).toBe(0);
  });
});

describe('the embedding window counts a list of kinds together', () => {
  /** Rows straight into `embeddings`, oldest first, in the given kind order. */
  const insertKinds = (order: ReadonlyArray<readonly [string, number]>): void => {
    let n = 0;
    for (const [kind, count] of order) {
      for (let i = 0; i < count; i++) {
        n += 1;
        db().prepare(`INSERT INTO embeddings (id, source_type, source_id, agent_id, content_preview, embedding, dimensions, embedding_model, created_at)
                       VALUES (?, ?, ?, NULL, 'p', ?, 4, ?, datetime('now'))`)
          .run(`emb-${n}`, kind, `src-${n}`, Buffer.from(new Float32Array([1, 0, 0, 0]).buffer), 'ollama:word-stub');
      }
    }
  };
  const maxRowidOf = (kind: string): number =>
    (db().prepare('SELECT MAX(rowid) AS r FROM embeddings WHERE source_type = ?').get(kind) as { r: number }).r;
  const minRowidOf = (kind: string): number =>
    (db().prepare('SELECT MIN(rowid) AS r FROM embeddings WHERE source_type = ?').get(kind) as { r: number }).r;

  it('with no agent, one window holds the newest rows of two kinds together', () => {
    insertKinds([['message', 2], ['technique', 5], ['summary', 2], ['technique', 5]]);
    const window = embeddingScopeWindow(db(), undefined, ['message', 'summary'], 3);
    expect(window.ceiling).toBe(maxRowidOf('summary'));
    expect(window.floor).toBe(minRowidOf('message'));
  });

  it('one kind in the list answers as before: the floor is 0 when the kind has fewer rows than the window', () => {
    insertKinds([['message', 2], ['technique', 5], ['summary', 2], ['technique', 5]]);
    expect(embeddingScopeWindow(db(), undefined, ['message'], 3).floor).toBe(0);
  });
});

describe('one walk answers many questions', () => {
  /** The word stub's rule, for a vector handed straight to the search. */
  const vec = (text: string): Float32Array =>
    Float32Array.from([...WORDS.map((w) => (text.toLowerCase().includes(w) ? 1 : 0)), 0.01]);

  /** A live source row and the vector of its words, stamped with the model in use, so the search may serve it. */
  const storeVector = (id: string, kind: 'message' | 'summary', text: string): void => {
    const vector = vec(text);
    const d = db();
    if (kind === 'message') {
      d.prepare('INSERT INTO messages (id, agent_id, role, lane, content) VALUES (?, ?, ?, ?, ?)')
        .run(id, AGENT, 'user', 'owner', text);
    } else {
      d.prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at)
                  VALUES (?, ?, 0, 'leaf', ?, 5, datetime('now'), datetime('now'))`).run(id, AGENT, text);
    }
    d.prepare(`INSERT INTO embeddings (id, source_type, source_id, agent_id, content_preview, embedding, dimensions, embedding_model, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`)
      .run(`emb-${id}`, kind, id, AGENT, text, Buffer.from(vector.buffer), vector.length, MODEL);
  };

  it('two questions of two kinds are answered from one list each, and the gap stays empty', async () => {
    storeVector('permit-msg', 'message', 'Film permit for the spring campaign shoot: 20 March at the pier.');
    storeVector('permit-sum', 'summary', 'The campaign shoot is booked at the pier.');
    storeVector('dentist-msg', 'message', 'Dentist booking in March: cleaning at 9.');

    const answer = await vectorSearchMany([vec('permit shoot'), vec('dentist')], AGENT, {
      kinds: ['message', 'summary'], limit: {}, minSimilarity: 0.3,
    });

    expect(answer).toHaveLength(2);
    expect(answer[0].message.map((hit) => hit.sourceId)).toEqual(['permit-msg']);
    expect(answer[0].summary.map((hit) => hit.sourceId)).toEqual(['permit-sum']);
    expect(answer[1].message.map((hit) => hit.sourceId)).toEqual(['dentist-msg']);
    expect(answer[1].summary).toEqual([]);
  });

  it('the stored vectors are walked once, however many questions the turn asks', async () => {
    storeVector('permit-msg', 'message', 'Film permit for the spring campaign shoot.');
    storeVector('dentist-msg', 'message', 'Dentist booking in March.');
    storeVector('hoa-msg', 'message', 'HOA fence dispute, hearing in March.');
    vi.mocked(boundedRecencyScan).mockClear();

    await vectorSearchMany([vec('permit'), vec('dentist'), vec('hoa fence')], AGENT, {
      kinds: ['message'], limit: {}, minSimilarity: 0.3,
    });

    expect(vi.mocked(boundedRecencyScan)).toHaveBeenCalledTimes(1);
  });

  it('a window smaller than the table lets the oldest matches fall out', async () => {
    for (let i = 0; i < 30; i++) storeVector(`permit-${i}`, 'message', 'Film permit for the shoot: 20 March.');
    for (let i = 0; i < 50; i++) storeVector(`dentist-${i}`, 'message', 'Dentist booking in March.');
    vi.mocked(boundedRecencyScan).mockClear();

    const answer = await vectorSearchMany([vec('permit')], AGENT, {
      kinds: ['message'], limit: {}, minSimilarity: 0.3, candidateRows: 50,
    });

    expect(answer[0].message).toEqual([]);
  });

  it('mustRelateTo leaves out rows that do not relate to the required vector', async () => {
    storeVector('permit-msg', 'message', 'permit campaign');
    storeVector('dentist-msg', 'message', 'permit dentist');

    const scoped = await vectorSearchMany([vec('permit')], AGENT, {
      kinds: ['message'], limit: {}, minSimilarity: 0.3,
      mustRelateTo: { vector: vec('campaign'), line: 0.35 },
    });
    expect(scoped[0].message.map((hit) => hit.sourceId)).toEqual(['permit-msg']);

    const unscoped = await vectorSearchMany([vec('permit')], AGENT, {
      kinds: ['message'], limit: {}, minSimilarity: 0.3,
    });
    expect(unscoped[0].message.map((hit) => hit.sourceId)).toEqual(['dentist-msg', 'permit-msg']);
  });

  it('a search of one kind answers as it did before the scan moved (passes before and after)', async () => {
    storeVector('permit-msg', 'message', 'Film permit for the spring campaign shoot.');
    storeVector('dentist-msg', 'message', 'Dentist booking in March.');

    const found = await vectorSearch('x', AGENT, { sourceType: 'message', queryEmbedding: vec('permit') });

    expect(found.map((hit) => hit.sourceId)).toEqual(['permit-msg']);
  });
});

describe('one retrieval finds older context of every kind', () => {
  const OLD_MSG = 'msg-old-permit';
  const seed = async (): Promise<void> => {
    db().prepare('INSERT INTO messages (id, agent_id, role, lane, content, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(OLD_MSG, AGENT, 'user', 'owner', 'The shoot permit is filed.', Date.now() - 30 * 86_400_000);
    db().prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at)
                  VALUES ('sum-shoot', ?, 0, 'leaf', 'The campaign shoot was planned.', 5, datetime('now'), datetime('now'))`).run(AGENT);
    await createEntry({
      agentId: AGENT, type: 'fact', tags: ['matter:spring campaign shoot'],
      content: 'Film permit for the spring campaign shoot: 20 March at the pier; a date change costs $2,400.',
    });
    await runBackfill();
  };
  /** One unfiled archive the Dreamer has not filed yet, holding one user line. */
  const seedArchive = (): void =>
    db().prepare(`INSERT INTO vault_conversations (id, agent_id, messages, message_count, token_count, earliest_at, latest_at, is_processed, poisoned)
                  VALUES ('arch-fence', ?, ?, 1, 5, datetime('now'), datetime('now'), 0, 0)`)
      .run(AGENT, JSON.stringify([{ role: 'user', content: 'We settled the fence quote with the lawyer on Tuesday.' }]));
  const ask = async (text: string, opts: { excludeIds?: Set<string>; embed?: boolean } = {}) =>
    (await retrieveByMeaning(AGENT, [{ text, embedding: opts.embed === false ? null : await generateEmbedding(text) }], {
      kinds: ['message', 'summary'], includeVault: true, includeArchives: true,
      excludeIds: opts.excludeIds ?? new Set(), perQuery: { message: 8, summary: 2, vault: 6 },
    }))[0];

  it('a text finds the old message, the summary and the vault memory that relate to it', async () => {
    await seed();
    const found = await ask('permit shoot');
    expect(found.msgHits.map((h) => h.sourceId)).toEqual([OLD_MSG]);
    expect(found.summaryHits.map((h) => h.sourceId)).toEqual(['sum-shoot']);
    expect(found.vaultHits.map((h) => h.content)).toEqual([expect.stringContaining('Film permit')]);
  });

  it('the recall block shows a recalled summary among the older lines', async () => {
    await seed();
    const found = await ask('permit shoot');
    const render = renderRecallLane({
      agentId: AGENT, includeVault: true, excludeIds: new Set(), alreadyAnsweredAskIds: new Set(), ...found,
    });
    expect(renderRecalledBlock(render!.payload!)).toContain('summary: The campaign shoot was planned.');
  });

  it('a text about something else finds none of them', async () => {
    await seed();
    const found = await ask('dentist');
    expect(found.msgHits).toEqual([]);
    expect(found.summaryHits).toEqual([]);
    expect(found.vaultHits).toEqual([]);
  });

  it('a message the view already shows is left out', async () => {
    await seed();
    expect((await ask('permit shoot', { excludeIds: new Set([OLD_MSG]) })).msgHits).toEqual([]);
  });

  it('with no embedding the word search finds the message and no summary is returned', async () => {
    await seed();
    const found = await ask('permit shoot', { embed: false });
    expect(found.msgHits.map((h) => h.sourceId)).toEqual([OLD_MSG]);
    expect(found.summaryHits).toEqual([]);
  });

  it('an unfiled archive line that relates is bridged in', async () => {
    seedArchive();
    const found = await ask('fence lawyer quote');
    expect(found.bridgeLines).toEqual([expect.stringContaining('fence quote with the lawyer')]);
  });

  it('a text about something else bridges no archive line', async () => {
    seedArchive();
    expect((await ask('dentist')).bridgeLines).toEqual([]);
  });
});

describe('a search over every kind leaves the raise record out', () => {
  /** The word stub's rule, for a vector handed straight to the search. */
  const vec = (text: string): Float32Array =>
    Float32Array.from([...WORDS.map((w) => (text.toLowerCase().includes(w) ? 1 : 0)), 0.01]);

  /** A live source row and the vector of its words, stamped with the model in use, so the search may serve it. */
  const storeVector = (id: string, kind: 'message' | 'raise', text: string): void => {
    const vector = vec(text);
    const d = db();
    if (kind === 'message') {
      d.prepare('INSERT INTO messages (id, agent_id, role, lane, content) VALUES (?, ?, ?, ?, ?)')
        .run(id, AGENT, 'user', 'owner', text);
    } else {
      d.prepare("INSERT INTO raises (id, agent_id, topic, state) VALUES (?, ?, ?, 'told')")
        .run(id, AGENT, text);
    }
    d.prepare(`INSERT INTO embeddings (id, source_type, source_id, agent_id, content_preview, embedding, dimensions, embedding_model, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`)
      .run(`emb-${id}`, kind, id, AGENT, text, Buffer.from(vector.buffer), vector.length, MODEL);
  };

  it('a search of kind all serves the message and no raise hit', async () => {
    storeVector('permit-msg', 'message', 'permit shoot');
    storeVector('permit-raise', 'raise', 'permit shoot');

    const found = await vectorSearch('x', AGENT, { sourceType: 'all', queryEmbedding: vec('permit shoot') });

    expect(found.map((hit) => hit.sourceId)).toEqual(['permit-msg']);
  });

  it('a search that names the raise kind still finds it (passes before and after)', async () => {
    storeVector('permit-raise', 'raise', 'permit shoot');

    const found = await vectorSearch('x', AGENT, { sourceType: 'raise', queryEmbedding: vec('permit shoot') });

    expect(found.map((hit) => hit.sourceId)).toEqual(['permit-raise']);
  });

  it('one walk with no kinds named holds no raise hit under the single list', async () => {
    storeVector('permit-msg', 'message', 'permit shoot');
    storeVector('permit-raise', 'raise', 'permit shoot');

    const answer = await vectorSearchMany([vec('permit shoot')], AGENT, { kinds: [], limit: {}, minSimilarity: 0 });

    expect(answer[0].all.map((hit) => hit.sourceId)).toEqual(['permit-msg']);
  });
});
