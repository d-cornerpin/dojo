// A turn through the real entry (`runV2Turn`) on the real migration chain, with the model and the tools scripted.
// Mocks in each file (`H` = this module):
//
//   vi.mock('../../../db/connection.js', async () => (await import(H)).connectionMock());
//   vi.mock('../../model.js', async (orig) => (await import(H)).modelMock(await orig()));
//   vi.mock('../../tools/index.js', async (orig) => (await import(H)).toolsMock(await orig()));
//   vi.mock('../../runtime.js', async () => (await import(H)).runtimeMock());
//   vi.mock('../../../memory/assembler.js', async () => (await import(H)).assemblerMock());
//   vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
//   vi.mock('../../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
//   vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
//   vi.mock('../../../logger.js', async () => (await import(H)).loggerMock());
import Database from 'better-sqlite3';
import type { ToolCall } from '@dojo/shared';
import { classifyToolResult } from '../../../tool-outcome.js';

export const AGENT = 'agent-desk';
const state: { db: Database.Database | null } = { db: null };
export const db = (): Database.Database => {
  if (!state.db) throw new Error('scripted-turn: test DB not initialized');
  return state.db;
};
export const connectionMock = () => ({ getDb: db, closeDb: () => {}, getDbPath: () => ':memory:' });

/** Every model call; `script` answers them in order (`during` runs while that call is out), then the model writes nothing. */
export const model = { calls: [] as Array<{ forceReply?: boolean }>, script: [] as Array<{ content?: string; reasoningContent?: string; toolCalls?: ToolCall[]; stopReason?: string; during?: () => unknown }> };
export const modelMock = (orig: object) => ({
  ...orig, getContextWindow: () => 200000,
  callModel: async (p: { forceReply?: boolean }) => {
    model.calls.push(p);
    const next = model.script.shift() ?? {};
    await next.during?.();
    const toolCalls = next.toolCalls ?? [];
    return { content: next.content ?? '', reasoningContent: next.reasoningContent, toolCalls, inputTokens: 1, outputTokens: 1, stopReason: next.stopReason ?? (toolCalls.length ? 'tool_use' : 'end_turn') };
  },
});
/** The names of the tools that ran, in order. */
export const toolsRun: string[] = [];
export const toolsMock = (orig: object) => ({
  ...orig,
  executeTool: async (_agentId: string, tc: ToolCall) => {
    toolsRun.push(tc.name);
    return classifyToolResult({ toolCallId: tc.id, name: tc.name, content: 'done', isError: false } as never);
  },
});
export const runtimeMock = () => ({
  getAgentRuntime: () => ({ handleMessage: async () => undefined }),
});
export const assemblerMock = () => ({
  assembleContext: async () => ({ systemPrompt: '<system prompt>', messages: [{ role: 'user', content: 'a new message' }] }),
});
export const embeddingsMock = () => ({
  queueEmbedding: () => {}, generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  storeEmbedding: async () => {}, refreshEmbedding: () => {},
});
const quiet = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
export const loggerMock = () => ({ createLogger: () => quiet, setLogBroadcast: () => {}, readLogEntries: () => [] });

/** A fresh database holding the main agent on a scripted model; `migrate` is the real chain. */
export function freshDesk(migrate: () => void): void {
  state.db?.close();
  state.db = new Database(':memory:');
  migrate();
  db().prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
                VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`).run();
  db().prepare(`INSERT INTO agents (id, name, model_id, status, config, classification) VALUES (?, 'Desk', 'm', 'idle', '{}', 'sensei')`).run(AGENT);
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(AGENT);
  model.calls.length = 0;
  model.script.length = 0;
  toolsRun.length = 0;
}

/** A restart as the database sees it: closed, and opened again from its bytes. */
export function reopenDesk(): void {
  const bytes = db().serialize();
  db().close();
  state.db = new Database(bytes);
  db().pragma('foreign_keys = ON');
}

export const forcedCalls = (): number => model.calls.filter((c) => c.forceReply === true).length;
/** The give-up cards the owner was shown: the platform's own rows, one per request held. */
export const cards = (): string[] => (db().prepare("SELECT content FROM messages WHERE role = 'system' AND content LIKE '%stopped trying%'")
  .all() as Array<{ content: string }>).map((r) => r.content);
