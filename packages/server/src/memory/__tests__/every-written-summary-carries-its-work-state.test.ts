// A summary is kept as its writer wrote it, and each owed line it names carries the state of that work on the spine:
// through the one door every writer uses, and through the nightly repair of flagged summaries. The writer is scripted.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]), queueEmbedding: () => {}, storeEmbedding: async () => {}, refreshEmbedding: () => {},
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/local-model-fit.js', async (orig) => ({ ...(await orig<object>()), freeWriterWindowTokens: async () => Number.MAX_SAFE_INTEGER }));
const DEAD = 'cmt:1a2b3c4d5e6f';
const WRITTEN = `The owner asked for the roof quote; it is still waiting on the contact's address [${DEAD}].`;
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: WRITTEN, toolCalls: [], usage: {} }),
  getContextWindow: () => 32_000, getModelOutputCap: () => 4096, getProviderCeilingTokens: () => null,
  effectiveContextWindow: (d: number) => d, resolveNumCtx: () => ({ effective: null }),
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { createLeafSummary } from '../dag.js';
import { generateSummary } from '../summarize.js';
import { runSummaryRebuildBatch } from '../summary-rebuild.js';
import { SUMMARY_OBLIGATION_MARK } from '../summary-obligations.js';
import { __resetSummaryWriterHealthForTests } from '../writer.js';
import { STANDARD_DECISION_MODEL } from '../../services/local-standard.js';
import { longTalk } from './helpers/long-talk.js';

const AGENT = 'agent-stamp';
const SOURCE = '[USER · the owner] Please email the roof quote to the contact today.\n---\n[ASSISTANT · the agent] I will email it as soon as I have the address.\n---\n'.repeat(16);
const db = (): Database.Database => mockDb.current!;
const decisionCalls = { n: 0 };

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  __resetSummaryWriterHealthForTests();
  db().prepare("INSERT INTO providers (id, name, type, base_url, auth_type, is_validated) VALUES ('ollama-local', 'Ollama', 'ollama', 'http://127.0.0.1:47171', 'none', 1)").run();
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled) VALUES ('m-decision', 'ollama-local', ?, ?, '["decision"]', 1)`).run(STANDARD_DECISION_MODEL.tag, STANDARD_DECISION_MODEL.tag);
  db().prepare("INSERT INTO providers (id, name, type, base_url, auth_type, is_validated) VALUES ('cloud', 'cloud', 'openai-compatible', 'https://example.invalid/v1', 'api_key', 1)").run();
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, input_cost_per_m, is_enabled) VALUES ('own', 'cloud', 'own', 'own', '["chat"]', 32000, 1, 1)`).run();
  db().prepare("INSERT INTO agents (id, name, model_id, status, config) VALUES (?, 'A', 'own', 'idle', '{}')").run(AGENT);
  db().prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at, closed_at)
    VALUES (?, 'commitment', ?, 'agent', 'tracker', ?, 'abandoned', 'tracker', 0, 0, 'email the roof quote', ?, ?, ?)`).run(DEAD, AGENT, DEAD, Date.now() - 86_400_000, Date.now(), Date.now());
  decisionCalls.n = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).endsWith('/v1/systemone')) decisionCalls.n += 1;
    return Response.json({ answers: { stated_current: { noul: 0.99 } } });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

describe('every written summary carries the work state of the owed lines it names', () => {
  it('a new summary is kept as written, with the stamp on its owed line and no decision-model call', async () => {
    const r = await generateSummary({ content: SOURCE, depth: 0, targetTokens: 400, agentId: AGENT, modelId: 'own' });
    expect(r).toMatchObject({ ok: true });
    const text = r.ok ? r.text : '';
    expect(text).toContain(WRITTEN);
    expect(text).toContain(`${SUMMARY_OBLIGATION_MARK}`);
    expect(text).toContain('abandoned');
    expect(decisionCalls.n).toBe(0);
  });

  it('a summary rewritten by the nightly repair carries the stamp too', async () => {
    const ids: string[] = [];
    for (let t = 1; t <= 3; t++) {
      ids.push(insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: `Please email the roof quote to the contact, turn ${t}.`, turnNumber: t }).id);
      ids.push(insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', turnNumber: t, content: longTalk(`I will email the roof quote once I have the address, turn ${t}.`) }).id);
    }
    createLeafSummary(AGENT, '[SOURCE: PM AGENT POKE] the roof quote', 40, ids, new Date().toISOString(), new Date().toISOString());
    await runSummaryRebuildBatch();
    const stored = (db().prepare('SELECT content FROM summaries WHERE agent_id = ?').get(AGENT) as { content: string }).content;
    expect(stored).toContain(WRITTEN);
    expect(stored).toContain(SUMMARY_OBLIGATION_MARK);
    expect(stored).toContain('abandoned');
  });
});
