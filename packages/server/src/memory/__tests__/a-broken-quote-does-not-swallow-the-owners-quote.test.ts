// A quote the model opens and never closes does not run on into the owner's real quote later on the line: his
// pasted words stay where the model put them.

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

const script: string[] = [];
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: script.shift() ?? 'unscripted', toolCalls: [], inputTokens: 0, outputTokens: 0, stopReason: 'end_turn' }),
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { OWNER_WORDS_MARK } from '../summary-owner-words.js';
import { generateSummary } from '../summarize.js';
import { longTalk } from './helpers/long-talk.js';

const AGENT = 'agent-broken-quote';
const WORDS = 'From now on X';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Broken Quote', 'idle')").run(AGENT);
  script.length = 0;
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a broken quote does not swallow the owner’s quote', () => {
  it('an unclosed quote before his real one on the same line leaves his quote in place', async () => {
    insertMessage({ id: 'owner-1', agentId: AGENT, role: 'user', lane: 'owner', content: WORDS, senderId: 'owner', channel: 'dashboard' });
    const seq = (mockDb.current!.prepare('SELECT seq FROM messages WHERE id = ?').get('owner-1') as { seq: number }).seq;
    const answer = `Sam wrote ${OWNER_WORDS_MARK}hello". The owner set ${OWNER_WORDS_MARK}${WORDS}")`;
    script.push(answer);
    const res = await generateSummary({
      content: longTalk(`[USER · Sam (email) · Oct 1, 2026, 08:00 AM UTC] hello, I hope the week is going well for everyone there\n`
        + `[USER · the owner · Oct 1, 2026, 09:00 AM UTC · said:#${seq}] ${WORDS}`),
      depth: 0, targetTokens: 500, agentId: AGENT, modelId: 'test-summary-writer',
    });
    expect(res.ok && res.text).toBe(answer);
  });
});
