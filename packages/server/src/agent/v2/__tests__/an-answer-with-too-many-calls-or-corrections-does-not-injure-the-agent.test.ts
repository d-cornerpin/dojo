// Real turns: an answer that asks for more calls than one answer runs, and a turn corrected many times, go on to
// their reply, and the agent stays well.
import { it, expect, beforeEach, vi } from 'vitest';
vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => (await import('./helpers/scripted-turn.js')).toolsMock(await orig()));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());
const putBacks = { on: false, n: 0 };
vi.mock('../../a2a-transport.js', async (orig) => {
  const real = await orig<typeof import('../../a2a-transport.js')>();
  return { ...real, joinOrderFor: (askId: string) => putBacks.on ? { putBackId: ++putBacks.n, text: `Answer ${putBacks.n} is back.`, firstLine: 'An answer is back.' } : real.joinOrderFor(askId) };
});

import { runV2Turn } from '../loop.js';
import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { AGENT, db, freshDesk, model, toolsRun } from './helpers/scripted-turn.js';

const read = (n: number) => ({ id: `c-${n}`, name: 'file_read', arguments: { path: `/tmp/note-${n}.txt` } });
const agent = (): unknown => db().prepare('SELECT status, last_error FROM agents WHERE id = ?').get(AGENT);
const rows = (role: string): string[] => (db().prepare('SELECT content FROM messages WHERE agent_id = ? AND role = ? ORDER BY seq').all(AGENT, role) as Array<{ content: string }>).map((r) => r.content);

beforeEach(() => {
  freshDesk(runMigrations);
  putBacks.on = false;
  db().prepare("INSERT OR IGNORE INTO conversations (id, agent_id, channel, provider, counterparty_id) VALUES ('conv-1', ?, 'dashboard', 'dashboard', 'owner')").run(AGENT);
  insertMessage({ id: 'm-1', agentId: AGENT, role: 'user', content: 'Read all my notes', channel: 'dashboard', conversationId: 'conv-1' });
});

it('150 calls in one answer: the first 100 run, the agent is told of the other 50 and answers', async () => {
  model.script.push({ toolCalls: Array.from({ length: 150 }, (_, i) => read(i)) }, { content: 'The notes are read.' });
  await runV2Turn(AGENT);
  expect(agent()).toEqual({ status: 'idle', last_error: null });
  expect(toolsRun).toHaveLength(100);
  const asked = (JSON.parse(rows('assistant')[0]) as Array<{ type: string; id: string }>).filter((b) => b.type === 'tool_use').map((b) => b.id);
  const results = JSON.parse(rows('tool')[0]) as Array<{ tool_use_id: string; content: string; is_error: boolean }>;
  expect(asked.length).toBeLessThanOrEqual(128);   // the most calls some providers take in one stored answer
  expect(results.map((r) => r.tool_use_id)).toEqual(asked);
  expect(results.filter((r) => r.is_error).map((r) => r.content)).toEqual([
    expect.stringContaining('asked for 150 calls, and only the first 100 of an answer run: this call and the 49 after it did not'),
  ]);
  expect(rows('assistant').at(-1)).toBe('The notes are read.');
});

it('a turn corrected 45 times goes on to its reply', async () => {
  putBacks.on = true;
  for (let i = 0; i < 45; i++) model.script.push({ toolCalls: [read(i)] });
  model.script.push({ content: 'The notes are read.' });
  await runV2Turn(AGENT);
  expect(putBacks.n).toBeGreaterThan(40);
  expect(agent()).toEqual({ status: 'idle', last_error: null });
  expect(rows('assistant').at(-1)).toBe('The notes are read.');
});
