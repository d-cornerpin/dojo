// The owner's words may hold double quotes: the engine still knows where his pasted words end, so a merge that
// drops them brings them back word for word, and no date bracket is written inside them.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));
// The small writer's free-memory gate (not this file's subject) reads the machine's Ollama: free memory is plenty here.
vi.mock('../../agent/local-model-fit.js', async (orig) => ({ ...(await orig<object>()), freeWriterWindowTokens: async () => Number.MAX_SAFE_INTEGER }));

interface Scripted { content: string; stopReason: string }
const script: Scripted[] = [];
vi.mock('../../agent/model.js', () => ({
  callModel: async () => {
    const next = script.shift() ?? { content: 'unscripted', stopReason: 'end_turn' };
    return { content: next.content, toolCalls: [], inputTokens: 0, outputTokens: 0, stopReason: next.stopReason };
  },
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { OWNER_WORDS_MARK } from '../summary-owner-words.js';
import { generateSummary } from '../summarize.js';
import { longTalk } from './helpers/long-talk.js';

const AGENT = 'agent-quoted-words';
const MODEL = 'test-summary-writer';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Quoted Words', 'idle')").run(AGENT);
  script.length = 0;
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const storeOwner = (content: string): number => {
  insertMessage({ id: 'owner-1', agentId: AGENT, role: 'user', lane: 'owner', content, senderId: 'owner', channel: 'dashboard' });
  return (mockDb.current!.prepare('SELECT seq FROM messages WHERE id = ?').get('owner-1') as { seq: number }).seq;
};
const summarize = async (content: string, depth: number, answer: string): Promise<string> => {
  script.push({ content: answer, stopReason: 'end_turn' });
  const res = await generateSummary({ content: depth === 0 ? longTalk(content) : content, depth, targetTokens: 500, agentId: AGENT, modelId: MODEL });
  expect(res.ok).toBe(true);
  return res.ok ? res.text : '';
};
const block = (id: string, body: string) =>
  `<summary id="${id}" depth="0" conversation="owner chat" earliest="Oct 1, 2026, 09:00 AM" latest="Oct 1, 2026, 10:00 AM">\n${body}\n</summary>`;

/** The owner's row summarized (the model cites nothing), then merged with a second summary by a model that drops him. */
async function mergedAfterFirst(words: string): Promise<string> {
  const seq = storeOwner(words);
  const first = await summarize(`[USER · the owner · Oct 1, 2026, 09:00 AM UTC · said:#${seq}] ${words}`, 0, 'Conversation: the owner. A naming rule was set.');
  expect(first).toContain(`${OWNER_WORDS_MARK}${words}")`);
  return summarize(`${block('s1', first)}\n${block('s2', 'Small talk only.')}`, 1, 'Conversation: the owner. A naming rule was set.');
}

describe('the owner’s words with a quote in them survive a merge', () => {
  it('a merge that drops his words, which hold double quotes, brings them back exactly', async () => {
    const words = 'From now on, call the project "Atlas" in every mail.';
    expect(await mergedAfterFirst(words)).toContain(`${OWNER_WORDS_MARK}${words}")`);
  });

  it('no date bracket is written inside his words that hold double quotes', async () => {
    const words = 'From now on, say "see you tomorrow" at the end.';
    const seq = storeOwner(words);
    const input = `[USER · the owner · Oct 1, 2026, 09:00 AM UTC · said:#${seq}] From now on, say "see you tomorrow (2026-10-02)" at the end.`;
    const text = await summarize(input, 0, 'The owner set a sign-off.');
    expect(text).toContain(`${OWNER_WORDS_MARK}${words}")`);
    expect(text).not.toContain('tomorrow (2026-10-02)');
  });

  it('a merge that drops his words without a double quote brings them back, as before', async () => {
    const words = 'From now on, call the project Atlas in every mail.';
    expect(await mergedAfterFirst(words)).toContain(`${OWNER_WORDS_MARK}${words}")`);
  });
});
