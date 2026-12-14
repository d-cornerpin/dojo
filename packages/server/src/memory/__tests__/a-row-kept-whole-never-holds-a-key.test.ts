// A row no writer could hold is kept whole as its summary. The stored summary text carries no key the owner typed
// in it; the kept-row pointer still reads the stored row unchanged.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-kept-whole-key', 'dojo.db'),
  };
});
vi.mock('../../logger.js', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../embeddings.js', () => ({ generateEmbedding: async () => new Float32Array([1, 0, 0, 0]), queueEmbedding: () => {}, storeEmbedding: async () => {}, refreshEmbedding: () => {} }));
vi.mock('../../vault/archive.js', () => ({ archiveMessagesBeforeCompaction: vi.fn(() => 'archive-1'), isDreamerIgnored: vi.fn(() => false), getArchiveHighWaterMark: vi.fn(() => null) }));

/** A writer that can never write anything holding the word UNWRITABLE (its answer is always cut). */
const writer = vi.hoisted(() => ({
  write: async (p: { content: string; targetTokens: number }) => {
    if (p.content.includes('UNWRITABLE')) return { ok: false as const, reason: 'the summary was cut off by the output limit before it finished', tooBig: true as const };
    const text = `A short summary in ${p.targetTokens} tokens.`;
    return { ok: true as const, text, tokenCount: Math.ceil(text.length / 4) };
  },
}));
vi.mock('../summarize.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../summarize.js')>()), generateSummary: writer.write }));

// Imported FIRST: a module first loaded while the summariser's mock factory runs binds the unmocked writer.
import { writeUncondensedPlaceholders, replaceUncondensedPlaceholders } from '../out-of-view.js';
import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { findToolResult } from '../kept-results.js';
import { __resetSummaryWriterHealthForTests } from '../writer.js';
import { REDACTED_CREDENTIAL } from '../../credentials/secret-values.js';

const AGENT = 'agent-kept-whole-key';
const KEY = 'sk-ant-api03-aB3dE5fGh7jK9lMn1pQ4rSt6uV8wXy2zA1bCd4eR';
const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  __resetSummaryWriterHealthForTests();
  mockDb.current = new Database(':memory:');
  db().pragma('foreign_keys = ON');
  runMigrations();
  db().prepare("INSERT INTO providers (id, name, type, base_url, auth_type, is_validated) VALUES ('p-w', 'W', 'openai-compatible', 'http://127.0.0.1:1', 'api_key', 1)").run();
  db().prepare("INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, input_cost_per_m, is_enabled) VALUES ('m-w', 'p-w', 'w', 'w', '[\"chat\"]', 131072, 0, 1)").run();
  db().prepare("INSERT INTO agents (id, name, model_id, status, config, session_started_at) VALUES (?, 'Kept whole', 'm-w', 'idle', '{}', '1970-01-01')").run(AGENT);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a row kept whole as a summary never holds a key', () => {
  it('the stored summary carries no sk-ant key, only the blank; its pointer still reads the stored row', async () => {
    const row = insertMessage({
      agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner',
      content: `UNWRITABLE-ROW My sign-in key is ${KEY}. ${'a long pasted document line. '.repeat(600)}`,
      turnNumber: 1,
    });
    const through = (db().prepare('SELECT MAX(seq) AS s FROM messages WHERE agent_id = ?').get(AGENT) as { s: number }).s;
    insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: 'ok', turnNumber: 9 });
    writeUncondensedPlaceholders(AGENT, through);
    await replaceUncondensedPlaceholders(AGENT);

    const kept = db().prepare('SELECT kind, content FROM summaries WHERE agent_id = ?').all(AGENT) as Array<{ kind: string; content: string }>;
    expect(kept.map((s) => s.kind)).toEqual(['kept_whole']);
    expect(kept[0].content).not.toContain('sk-ant-api03');
    expect(kept[0].content).toContain(REDACTED_CREDENTIAL);
    expect(findToolResult(AGENT, `msg:${row.id}`)?.content).toContain(KEY);
  });
});
