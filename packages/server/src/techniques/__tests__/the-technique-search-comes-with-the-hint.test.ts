// The technique search is loaded only for an agent whose techniques are too many to list, together with the line that
// says to search. Whole turns through `runV2Turn` with the real instructions and tools; scripted: the model's replies.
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

import { runV2Turn } from '../../agent/v2/loop.js';
import { getFilteredTools } from '../../agent/tools/surface.js';
import { clearPlatformConfigCache } from '../../config/platform.js';
import { runMigrations } from '../../db/migrations.js';
import { submitUserMessage } from '../../gateway/routes/chat.js';
import { filterToolsForApiCall, getAgentAlwaysLoadedTools, resetRehydrationForTests } from '../../tools/tool-docs.js';
import { resetSessionToolSetsForTests } from '../../tools/tool-session-set.js';

type Call = { name: string; arguments: Record<string, unknown> };
type Sent = { tools: string[]; toolBytes: string; techniques: string };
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

/** One turn: each planned call is one reply of the model, then a plain reply ends it. Returns the tool results so far. */
async function turn(agentId: string, calls: Call[] = []): Promise<string> {
  expect((await submitUserMessage(agentId, 'Please file the invoice from the supplier.')).ok).toBe(true);
  let pass = 0;
  callModelSpy.mockImplementation(async (p: { systemPrompt: string }) => {
    const tools = filterToolsForApiCall(agentId, getFilteredTools(agentId), getAgentAlwaysLoadedTools(agentId));
    sent.push({ tools: tools.map((t) => t.name), toolBytes: JSON.stringify(tools), techniques: techniquesPart(p.systemPrompt) });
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
  restart();
  sent = [];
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

  it('is loaded with the hint, and the call the hint names finds and opens the technique', async () => {
    publish(300);
    const results = await turn(agentId, [
      { name: 'list_techniques', arguments: { query: 'supplier invoice' } },
      { name: 'technique_read', arguments: { name: 'supplier-invoice' } },
    ]);
    expect(sent[0].techniques).toContain('list_techniques(query=');
    expect(sent[0].techniques).not.toContain('supplier-invoice');
    expect(sent[0].tools).toContain('list_techniques');
    expect(results).toContain('Supplier invoice (supplier-invoice)');
    expect(results).toContain('Match the invoice with the order');
  });

  it('keeps the same tools and the same hint from call to call, turn to turn and over a restart', async () => {
    publish(300);
    await turn(agentId, [{ name: 'list_techniques', arguments: { query: 'supplier invoice' } }]);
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
