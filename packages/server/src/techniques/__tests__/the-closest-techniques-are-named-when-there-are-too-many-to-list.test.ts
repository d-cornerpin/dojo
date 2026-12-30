// An agent with too many techniques to list reads only their number in its instructions; the engine names the five closest
// to each request beside it, and the search is loaded for when they are not enough. Whole turns through `runV2Turn` with
// the real instructions and tools; scripted: the model's replies and what the search by meaning finds.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
const callModelSpy = vi.fn();
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../agent/model.js', async (original) => ({
  ...(await original<typeof import('../../agent/model.js')>()), callModel: (...a: unknown[]) => callModelSpy(...a), getContextWindow: () => 200_000,
}));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: async () => null, queueEmbedding: () => undefined, storeEmbedding: async () => undefined, refreshEmbedding: () => undefined,
}));

const search = vi.hoisted(() => ({ hits: null as Array<{ sourceId: string; similarity: number }> | null, asked: [] as string[] }));
vi.mock('../../memory/vector-search.js', async (original) => ({
  ...(await original<typeof import('../../memory/vector-search.js')>()),
  vectorSearch: async (q: string, _a?: string, o?: { sourceType?: string }) => {
    if (o?.sourceType === 'technique') search.asked.push(q);
    if (!search.hits) throw new Error('embedding service unavailable');
    return o?.sourceType === 'technique' ? search.hits : [];
  },
}));

import { runV2Turn } from '../../agent/v2/loop.js';
import { deliverA2AMessage } from '../../agent/a2a-transport.js';
import { forgetAccessGrants, getAccessGrants } from '../../agent/access/read.js';
import { getFilteredTools } from '../../agent/tools/surface.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { runMigrations } from '../../db/migrations.js';
import { insertEngineEventIfAbsent } from '../../memory/message-store.js';
import { submitUserMessage } from '../../gateway/routes/chat.js';
import { filterToolsForApiCall, getAgentAlwaysLoadedTools, resetRehydrationForTests } from '../../tools/tool-docs.js';
import { resetSessionToolSetsForTests } from '../../tools/tool-session-set.js';

type Call = { name: string; arguments: Record<string, unknown> };
type Sent = { tools: string[]; toolBytes: string; techniques: string; beside: string };
const MAIN = 'agent-main', HELPER = 'agent-helper';
const db = () => mockDb.current!;
let dir = '', sent: Sent[] = [];

const techniquesPart = (system: string): string => {
  const at = system.indexOf('## Available Techniques');
  return at < 0 ? '' : system.slice(at).split(/\n(?=## )/)[0];
};

function publish(count: number): void {
  const insert = db().prepare("INSERT INTO techniques (id,name,description,state,directory_path,enabled) VALUES (?,?,?,'published',?,1)");
  for (let i = 0; i < count; i++) insert.run(`sorting-the-shed-${i}`, `Sorting the shed ${i}`, 'How the shed is sorted, shelf by shelf.', dir);
  insert.run('supplier-invoice', 'Supplier invoice', 'How a supplier invoice is checked and filed.', dir);
}
const hits = (...found: Array<[string, number]>): void => { search.hits = found.map(([sourceId, similarity]) => ({ sourceId, similarity })); };
const ids = (text: string): string[] => [...text.matchAll(/^- \*\*.*?\*\* \(([^)]+)\):/gm)].map((m) => m[1]);

/** One turn: each planned call is one reply of the model, then a plain reply ends it. Returns the tool results so far. */
async function turn(agentId: string, calls: Call[] = [], arrive?: () => unknown): Promise<string> {
  if (arrive) await arrive();
  else expect((await submitUserMessage(agentId, 'Please file the invoice from the supplier.')).ok).toBe(true);
  let pass = 0;
  callModelSpy.mockImplementation(async (p: { systemPrompt: string; messages: Array<{ content: unknown }> }) => {
    const tools = filterToolsForApiCall(agentId, getFilteredTools(agentId), getAgentAlwaysLoadedTools(agentId));
    sent.push({ tools: tools.map((t) => t.name), toolBytes: JSON.stringify(tools), techniques: techniquesPart(p.systemPrompt),
      beside: p.messages.map((m) => m.content).filter((c) => typeof c === 'string' && c.startsWith('[Engine note: ') && c.includes('saved technique')).join('\n') });
    const next = calls[pass++];
    return { content: next ? 'On it.' : 'Done for now.', toolCalls: next ? [{ id: `c-${sent.length}`, ...next }] : [], inputTokens: 1, outputTokens: 1, stopReason: next ? 'tool_use' : 'end_turn' };
  });
  await runV2Turn(agentId);
  return JSON.stringify(db().prepare("SELECT content FROM messages WHERE agent_id = ? AND role = 'tool' ORDER BY rowid").pluck().all(agentId));
}
const restart = (): void => { resetSessionToolSetsForTests(); resetRehydrationForTests(); };

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'search-hint-'));
  fs.writeFileSync(path.join(dir, 'TECHNIQUE.md'), '# Steps\nMatch the invoice with the order, then file it.\n');
  db().prepare("INSERT INTO providers (id,name,type,auth_type) VALUES ('p','P','anthropic','api_key')").run();
  db().prepare(`INSERT INTO models (id,provider_id,name,api_model_id,capabilities,context_window,is_enabled) VALUES ('m','p','M','m-1','["text","tools"]',200000,1)`).run();
  const agent = db().prepare("INSERT INTO agents (id,name,model_id,status,config,classification) VALUES (?,?,'m','idle','{}',?)");
  agent.run(MAIN, 'Main', 'sensei'); agent.run(HELPER, 'Helper', 'apprentice');
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  clearPlatformConfigCache();
  forgetAccessGrants();
  restart();
  sent = []; search.hits = []; search.asked = [];
});
afterEach(() => { db().close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe.each([MAIN, HELPER])('the technique search of %s', (agentId) => {
  it('is not loaded, and the technique list does not name it, while the techniques fit', async () => {
    publish(5);
    await turn(agentId);
    expect(sent[0].techniques).toContain('supplier-invoice');
    expect(sent[0].techniques).not.toContain('list_techniques');
    expect(sent[0].tools).not.toContain('list_techniques');
  });

  it('is loaded when there are too many to list, and finds and opens a technique', async () => {
    publish(300);
    const results = await turn(agentId, [
      { name: 'list_techniques', arguments: { query: 'supplier invoice' } },
      { name: 'technique_read', arguments: { name: 'supplier-invoice' } },
    ]);
    expect(sent[0].techniques).toContain('You have 301 saved techniques');
    expect(sent[0].techniques).not.toContain('supplier-invoice');
    expect(sent[0].tools).toContain('list_techniques');
    expect(results).toContain('Supplier invoice (supplier-invoice)');
    expect(results).toContain('Match the invoice with the order');
  });

  it('keeps the same tools and the same instructions from call to call, turn to turn and over a restart', async () => {
    publish(300);
    hits(['supplier-invoice', 0.6]);
    await turn(agentId, [{ name: 'list_techniques', arguments: { query: 'supplier invoice' } }]);
    hits(['sorting-the-shed-7', 0.6]);
    await turn(agentId);
    expect(new Set(sent.map((s) => s.toolBytes + s.techniques)).size).toBe(1);
    await turn(agentId, [{ name: 'load_tool_docs', arguments: { tools: ['web_fetch'] } }]);
    const loaded = sent.at(-1)!;
    expect(loaded.tools.slice(-2)).toEqual(['list_techniques', 'web_fetch']);
    restart();
    await turn(agentId);
    expect(sent.at(-1)!.toolBytes).toBe(loaded.toolBytes);
  });
});

describe('beside the request of an agent with too many techniques to list', () => {
  beforeEach(() => publish(300));
  const near = (n: number): Array<[string, number]> => Array.from({ length: n }, (_, i) => [`sorting-the-shed-${i}`, 0.6 - i / 100]);

  it('stand the five closest with their descriptions, on every call of the turn', async () => {
    hits(...near(3), ['supplier-invoice', 0.55], ...near(9).slice(3));
    await turn(MAIN, [{ name: 'list_techniques', arguments: { query: 'invoice' } }]);
    expect(ids(sent[0].beside)).toHaveLength(5);
    expect(sent[0].beside).toContain('- **Supplier invoice** (supplier-invoice): How a supplier invoice is checked and filed.');
    expect(sent[0].beside).toContain('technique_read(name=');
    expect(sent[0].beside).toContain('list_techniques(query=');
    expect(sent[1].beside).toBe(sent[0].beside);
  });

  it('is always the best match by words, though five others are closer in meaning', async () => {
    hits(...near(9));
    await turn(MAIN);
    expect(ids(sent[0].beside)).toHaveLength(5);
    expect(ids(sent[0].beside)).toContain('supplier-invoice');
  });

  it('stands nothing when nothing is close, whatever words it shares', async () => {
    hits(...near(9).map(([id, s]): [string, number] => [id, s - 0.11]));
    await turn(MAIN);
    expect(sent[0].beside).toBe('');
  });

  it('stand the matches by words when the embedding service is missing', async () => {
    search.hits = null;
    await turn(MAIN);
    expect(ids(sent[0].beside)[0]).toBe('supplier-invoice');
    expect(ids(sent[0].beside).length).toBeLessThanOrEqual(5);
  });

  it('stands a learned one that is closer than five of the owner\'s', async () => {
    db().prepare("UPDATE techniques SET learned_from = 'batch-1' WHERE id = 'supplier-invoice'").run();
    hits(['supplier-invoice', 0.61], ...near(9));
    await turn(MAIN, [], () => submitUserMessage(MAIN, 'Do the paper from yesterday.'));
    expect(sent[0].beside).toMatch(/\(supplier-invoice\).*\(learned by the Dojo\)/);
  });

  it('never stands one that is switched off or not granted', async () => {
    db().prepare("UPDATE techniques SET enabled = 0 WHERE id = 'sorting-the-shed-0'").run();
    const grants = { ...structuredClone(getAccessGrants(HELPER)), techniques: Array.from({ length: 300 }, (_, i) => `sorting-the-shed-${i}`) };
    db().prepare('UPDATE agents SET permissions = ? WHERE id = ?').run(JSON.stringify({ grants }), HELPER);
    forgetAccessGrants();
    hits(['supplier-invoice', 0.9], ...near(9));
    await turn(HELPER);
    expect(ids(sent[0].beside)).toHaveLength(5);
    expect(sent[0].beside).not.toMatch(/supplier-invoice|\(sorting-the-shed-0\)/);
  });

  it('stands no word of the search for an agent that may not search', async () => {
    const grants = structuredClone(getAccessGrants(HELPER));
    grants.tools.deny = ['list_techniques'];
    db().prepare('UPDATE agents SET permissions = ? WHERE id = ?').run(JSON.stringify({ grants }), HELPER);
    forgetAccessGrants();
    hits(['supplier-invoice', 0.6]);
    await turn(HELPER);
    expect(ids(sent[0].beside)).toContain('supplier-invoice');
    expect(sent[0].beside + sent[0].techniques + sent[0].tools.join()).not.toContain('list_techniques');
  });

  it('they stand for work another agent hands over, named and never whole', async () => {
    hits(['supplier-invoice', 0.9]);
    await turn(HELPER, [], async () => expect((await deliverA2AMessage({
      intent: 'ASSIGN', threadId: 'thread-1', requiresResponse: true, payload: 'File the invoice from the supplier.', toAgent: HELPER, fromAgent: MAIN,
    })).delivered).toBe(true));
    expect(ids(sent[0].beside)[0]).toBe('supplier-invoice');
    expect(sent[0].beside).not.toContain('Match the invoice with the order');
    expect(search.asked).toEqual(['File the invoice from the supplier.']);
  });

  it('they stand for a scheduled run', async () => {
    hits(['supplier-invoice', 0.6]);
    await turn(MAIN, [], () => insertEngineEventIfAbsent({
      id: 'run-1', agentId: MAIN, sourceAgentId: null, originIntent: 'scheduler',
      content: '[SOURCE: SCHEDULER: automated scheduled task trigger, not a message from the user] [Scheduled Task, Run #1] File the supplier invoice\n\nTask ID: t-1\nRun ID: run-1\n\nIf the owner must finish a browser step, use web_browse hand_over.',
    } as never));
    expect(ids(sent[0].beside)[0]).toBe('supplier-invoice');
    expect(search.asked).toEqual(['File the supplier invoice']);
  });
});
