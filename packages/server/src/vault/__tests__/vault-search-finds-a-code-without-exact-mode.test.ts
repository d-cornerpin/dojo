// A vault_search for a code or a number must find the entry that holds it without the model asking for
// exact letters: one call runs the letter leg and the meaning leg together, the exact-letter hits are
// listed first, the meaning hits follow, and each entry is listed once.
//
// Every fixture is generated and fictional.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dbDir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-m10-codehunt-'));
const dbPath = path.join(dbDir, 'fixture.db');
let db: Database.Database | null = null;

vi.mock('../../logger.js', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../db/connection.js', () => ({
  getDbPath: () => dbPath,
  getDb: () => {
    if (!db) throw new Error('fixture not open');
    return db;
  },
}));
// The query embeds to one fixed vector; the vectors stored on the entries decide who reads as a
// meaning hit, so a case can make the two legs disagree without a network call.
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0, 0, 0, 0, 0]),
  queueEmbedding: () => { /* not exercised */ },
  isEmbeddingBackendUnavailable: () => false,
  warnEmbeddingBackendAbsentOnce: () => { /* not exercised */ },
}));

import { executeVaultSearch } from '../tools.js';
import { getAllToolDefinitions } from '../../agent/tools/definitions.js';
import { resetReaderPoolForTest, terminateReaderPool } from '../../memory/reader-pool.js';

const AGENT = 'agent-codehunt';
// Against the query vector above: NEAR scores 0.99 (a meaning hit), FAR scores 0 (invisible to meaning).
const NEAR = Buffer.from(new Float32Array([0.9, 0.1, 0, 0, 0, 0, 0, 0]).buffer);
const FAR = Buffer.from(new Float32Array([0, 1, 0, 0, 0, 0, 0, 0]).buffer);

beforeAll(() => {
  const d = new Database(dbPath);
  d.pragma('journal_mode = WAL');
  d.exec(`CREATE TABLE vault_entries (
      embedding_model TEXT DEFAULT 'ollama:nomic-embed-text',
    id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, agent_name TEXT,
    type TEXT NOT NULL DEFAULT 'fact', content TEXT NOT NULL, context TEXT,
    confidence REAL DEFAULT 1.0, is_permanent INTEGER DEFAULT 0, tags TEXT DEFAULT '[]',
    is_pinned INTEGER DEFAULT 0, is_obsolete INTEGER DEFAULT 0, superseded_by TEXT,
    retrieval_count INTEGER DEFAULT 0, last_retrieved_at TEXT, source_conversation_id TEXT,
    source TEXT DEFAULT 'extraction', embedding BLOB, namespace TEXT, citation TEXT,
    created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
  )`);
  // The unfiled-archive bridge reads this on every search; empty is the ordinary case.
  d.exec(`CREATE TABLE vault_conversations (
    id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, agent_name TEXT, messages TEXT NOT NULL,
    message_count INTEGER NOT NULL, token_count INTEGER NOT NULL, earliest_at TEXT NOT NULL,
    latest_at TEXT NOT NULL, is_processed INTEGER DEFAULT 0, processed_at TEXT,
    attempts INTEGER DEFAULT 0, poisoned INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  const ins = d.prepare(`INSERT INTO vault_entries (id, agent_id, type, content, embedding)
    VALUES (?, ?, 'fact', ?, ?)`);
  d.transaction(() => {
    // Holds the number, but its vector is far from the query: only the letters can find it.
    ins.run('gate-code', AGENT, 'Gate code 4417 for the fictional side entrance.', FAR);
    // Reads close to a query whose letters appear nowhere in it: only meaning can find it.
    ins.run('meaning-only', AGENT, 'The spare entrance number for the fictional shed is kept in the kitchen drawer.', NEAR);
    // Found by both legs at once; it must still be listed once.
    ins.run('order-both', AGENT, 'Order code ORD-88 for the fictional desk lamp.', NEAR);
    // The newest ten all carry the letters a search for "the" matches.
    for (let i = 0; i < 10; i += 1) {
      ins.run(`the-${i}`, AGENT, `the fictional note number ${i}`, FAR);
    }
  })();
  d.close();
  db = new Database(dbPath);
});

afterAll(async () => {
  await terminateReaderPool();
  db?.close();
  db = null;
  fs.rmSync(dbDir, { recursive: true, force: true });
});

beforeEach(() => {
  resetReaderPoolForTest();
});

describe('one vault_search finds a code by its letters without being told to', () => {
  it('a bare query for the number finds the entry that holds it', async () => {
    // No mode anywhere: the entry embeds far from the query, so only the letter leg can return it.
    const out = await executeVaultSearch(AGENT, { query: '4417' });
    expect(out).toContain('ID: gate-code');
    expect(out).toContain('(exact letters first, then by meaning)');
  }, 60_000);

  it('an entry that matches only in meaning still comes back', async () => {
    const out = await executeVaultSearch(AGENT, { query: 'workshop key location' });
    expect(out).toContain('ID: meaning-only');
    expect(out).toContain('Similarity:');
  }, 60_000);

  it('an entry found by both legs is listed once', async () => {
    const out = await executeVaultSearch(AGENT, { query: 'ORD-88' });
    expect(out.match(/ID: order-both/g)).toHaveLength(1);
  }, 60_000);

  it('the letter leg is capped at half the limit, so ten letter matches list three', async () => {
    const out = await executeVaultSearch(AGENT, { query: 'the', limit: 5 });
    expect(out.match(/ID: the-\d+/g), 'the letter leg listed more or fewer than half the limit')
      .toHaveLength(3);
    expect(out).toContain('Found 5 vault entries');
  }, 60_000);

  it('a call still passing mode: exact gets the merged answer and the new header', async () => {
    const out = await executeVaultSearch(AGENT, { query: '4417', mode: 'exact' });
    expect(out).toContain('ID: gate-code');
    expect(out).toContain('(exact letters first, then by meaning)');
  }, 60_000);
});

describe('the vault_search definition', () => {
  it('has no mode argument and says every search matches the exact letters', () => {
    const def = getAllToolDefinitions().find((t) => t.name === 'vault_search');
    expect(def?.input_schema.properties).not.toHaveProperty('mode');
    expect(def?.description).toContain('exact letters');
  });
});
