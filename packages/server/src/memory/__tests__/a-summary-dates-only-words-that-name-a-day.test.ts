// A summary carries a date only where the words name a day: a length of time ("finished in 3 days") or a weekday
// inside a name ("Friday Night Lights", "Black Friday") gets none, in the input or in the written summary.
process.env.TZ = 'America/Los_Angeles';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));
vi.mock('../../agent/local-model-fit.js', async (orig) => ({ ...(await orig<object>()), freeWriterWindowTokens: async () => Number.MAX_SAFE_INTEGER }));

const script: string[] = [];
vi.mock('../../agent/model.js', () => ({
  callModel: async () => ({ content: script.shift() ?? 'unscripted', toolCalls: [], inputTokens: 0, outputTokens: 0, stopReason: 'end_turn' }),
}));

import { runMigrations } from '../../db/migrations.js';
import { buildLeafSummaryInput } from '../compaction.js';
import { generateSummary } from '../summarize.js';
import { longTalk } from './helpers/long-talk.js';
import type { Message } from '@dojo/shared';

const AGENT = 'agent-summary-named-days';
const SUNDAY = '2026-12-13T23:31:00Z';
/** The summariser's input for one user row of the Sunday 2026-12-13. */
const inputOf = (content: string): string => buildLeafSummaryInput([{
  id: `user-${content}`, agentId: AGENT, role: 'user', content,
  tokenCount: null, modelId: null, cost: null, latencyMs: null, createdAt: SUNDAY,
} as Message]);

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Named Days', 'idle')").run(AGENT);
  script.length = 0;
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a summary dates only words that name a day', () => {
  it('a length of time and a weekday inside a name get no date', () => {
    expect(inputOf('The build finished in 3 days and we shipped.')).not.toContain('days (');
    expect(inputOf('I watched Friday Night Lights')).not.toContain('Friday (');
    expect(inputOf('the Black Friday sale')).not.toContain('Friday (');
  });

  it('a repeating day, a range of weekdays and a possessive get no date', () => {
    for (const words of ['I have the gym every Monday', 'call every other Friday', 'trash goes out each Tuesday', 'swim every Monday, Wednesday and Friday',
      'I work Monday to Friday', 'open Tuesday through Saturday', "put today's date on it", "Friday's report"]) {
      expect(inputOf(words), words).toContain(words);
    }
    expect(inputOf('I am free Monday and Friday')).toContain('Monday (2026-12-07 or 2026-12-14) and Friday (');
  });

  it('a day said ahead still gets its date', () => {
    expect(inputOf('I will send it in 3 days')).toContain('in 3 days (2026-12-16)');
    expect(inputOf("we'll meet on Friday")).toContain('on Friday (2026-12-11 or 2026-12-18)');
  });

  it('a summary that writes "Friday Night Lights" while its input dated another "Friday" is left as written', async () => {
    const written = 'They meet Friday and later watched Friday Night Lights.';
    script.push(written);
    const res = await generateSummary({ content: longTalk(inputOf('see you Friday')), depth: 0, targetTokens: 500, agentId: AGENT, modelId: 'test-named-days' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).toContain('watched Friday Night Lights.');
    expect(res.text).toContain('meet Friday (2026-12-11 or 2026-12-18)');
  });
});
