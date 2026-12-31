// A relative date in a summary is the real date: the day is arithmetic on the row's recorded instant, which the
// engine holds and a small model does not, so the engine writes it beside the phrase and never states a day
// it cannot know (a phrase that can mean two days carries both); after the model has written, the engine settles
// the summary's phrases against the dates it wrote in the input, so the model's wrong or missing day never stays.
process.env.TZ = 'America/Los_Angeles';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

// The summary door (`summarize.ts`) reads the ledger for its own passages; each test gets a fresh one.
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
import { buildLeafSummaryInput } from '../compaction.js';
import { insertMessage } from '../message-store.js';
import { getMessagesByIds } from '../store.js';
import { generateSummary } from '../summarize.js';
import { longTalk } from './helpers/long-talk.js';
import type { Message } from '@dojo/shared';

const AGENT = 'agent-summary-dates';
/** A row as the ledger serves it; only the role, the words and the recorded instant matter here. */
const row = (role: Message['role'], content: string, createdAt: string): Message => ({
  id: `${role}-${createdAt}`, agentId: AGENT, role, content,
  tokenCount: null, modelId: null, cost: null, latencyMs: null, createdAt,
});

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Summary Dates', 'idle')").run(AGENT);
  script.length = 0;
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a relative date in a summary is the real date', () => {
  it('"next Friday" said on a Sunday is that Friday', () => {
    const input = buildLeafSummaryInput([
      row('user', "let's meet next Friday to go over the Q1 numbers", '2026-12-13T23:31:00Z'),
    ]);
    expect(input).toContain('next Friday (2026-12-18)');
  });

  it('"next Friday" said on a Wednesday can mean this week\'s or next week\'s, so both days are written', () => {
    const input = buildLeafSummaryInput([
      row('user', "let's meet next Friday to go over the Q1 numbers", '2026-12-09T20:00:00Z'),
    ]);
    expect(input).toContain('next Friday (2026-12-11 or 2026-12-18)');
  });

  it('"on Monday" said on a Wednesday can mean the Monday before or the one after, so both days are written', () => {
    const input = buildLeafSummaryInput([
      row('user', 'I called the plumber on Monday.', '2026-12-16T20:00:00Z'),
    ]);
    expect(input).toContain('on Monday (2026-12-14 or 2026-12-21)');
  });

  it('"this Friday" said on a Wednesday carries the Friday before and the Friday after', () => {
    const input = buildLeafSummaryInput([
      row('user', 'this Friday works for me.', '2026-12-16T20:00:00Z'),
    ]);
    expect(input).toContain('this Friday (2026-12-11 or 2026-12-18)');
  });

  it('"on Wednesday" said on that Wednesday carries the day itself and the next', () => {
    const input = buildLeafSummaryInput([
      row('user', 'on Wednesday the shop was closed.', '2026-12-16T20:00:00Z'),
    ]);
    expect(input).toContain('on Wednesday (2026-12-16 or 2026-12-23)');
  });

  it('"tomorrow" is the local day after the row, not the UTC one', () => {
    const input = buildLeafSummaryInput([
      row('user', 'I will send the deck tomorrow.', '2026-12-14T07:30:00Z'),
    ]);
    expect(input).toContain('tomorrow (2026-12-14)');
  });

  it('"last Friday" and "in two weeks" of that same local Sunday carry their days', () => {
    const input = buildLeafSummaryInput([
      row('user', 'the vendor called last Friday.', '2026-12-14T07:30:00Z'),
      row('assistant', 'I will have the quotes out in two weeks.', '2026-12-14T07:31:00Z'),
    ]);
    expect(input).toContain('last Friday (2026-12-11)');
    expect(input).toContain('in two weeks (2026-12-27)');
  });

  it('a tool row keeps its words as they are: its "tomorrow" is not the message\'s day', () => {
    const input = buildLeafSummaryInput([
      row('tool', 'Reminder stored to fire tomorrow.', '2026-12-13T23:31:00Z'),
    ]);
    expect(input).toContain('fire tomorrow.');
    expect(input).not.toContain('tomorrow (');
  });
});

// A weak model still writes the phrase bare, or its own wrong day beside it; the engine settles the written
// summary against the date form its input carries, and keeps the model's other words.
const MODEL = 'test-summary-dates-writer';
/** The Sunday 2026-12-13 row and the Wednesday 2026-12-09 row, as the summariser is handed them. */
const sundayInput = (): string => buildLeafSummaryInput([row('user', "let's meet next Friday to go over the Q1 numbers", '2026-12-13T23:31:00Z')]);
const wednesdayInput = (): string => buildLeafSummaryInput([row('user', "let's meet next Friday to go over the Q1 numbers", '2026-12-09T20:00:00Z')]);
/** The Wednesday 2026-12-16 plumber row, as the summariser is handed it. */
const plumberInput = (): string => buildLeafSummaryInput([row('user', 'I called the plumber on Monday.', '2026-12-16T20:00:00Z')]);

describe('the engine settles the written summary against the dates in its input', () => {
  /** The text `generateSummary` keeps after a writer that answered exactly `written`. */
  const kept = async (written: string, input: string): Promise<string> => {
    script.push({ content: written, stopReason: 'end_turn' });
    const res = await generateSummary({ content: longTalk(input), depth: 0, targetTokens: 500, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return '';
    return res.text;
  };

  it('the model’s wrong day beside the phrase is replaced by the engine’s day', async () => {
    const text = await kept('Meeting next Friday (Dec 19) on Q1.', sundayInput());
    expect(text).toContain('next Friday (2026-12-18)');
    expect(text).not.toContain('Dec 19');
  });

  it('a wrong day written with a short weekday is replaced too', async () => {
    const text = await kept('Meeting next Friday (Fri, Dec 19) on Q1, and next Friday (Thurs. Dec 19) again.', sundayInput());
    expect(text).not.toContain('Dec 19');
  });

  it('a quantity or a time in brackets stays, with the day before it', async () => {
    const text = await kept('Deliver next Friday (12 boxes).', sundayInput());
    expect(text).toContain('next Friday (2026-12-18) (12 boxes)');
  });

  it('the phrase the model wrote with no day gets the engine’s day beside it', async () => {
    const text = await kept('Meeting next Friday on Q1.', sundayInput());
    expect(text).toContain('next Friday (2026-12-18)');
  });

  it('a summary that already carries the engine’s form is kept byte for byte', async () => {
    const written = 'Meeting next Friday (2026-12-18) on Q1.';
    expect(await kept(written, sundayInput())).toBe(written);
  });

  it('the phrase inside the owner’s word-for-word quote stays exactly as he wrote it', async () => {
    insertMessage({ id: 'owner-1', agentId: AGENT, role: 'user', lane: 'owner', content: "let's meet next Friday", senderId: 'owner', channel: 'dashboard' });
    const owner = { ...getMessagesByIds(['owner-1'])[0], createdAt: '2026-12-13T23:31:00Z' };
    const quote = '(word for word: "let\'s meet next Friday")';
    const text = await kept(`He said ${quote}.`, buildLeafSummaryInput([owner]));
    expect(text).toContain(quote);
  });

  it('a phrase the input dates two ways carries both days', async () => {
    const text = await kept('next Friday', wednesdayInput());
    expect(text).toContain('next Friday (2026-12-11 or 2026-12-18)');
  });

  it('the model’s right day beside an ambiguous “on Monday” becomes both days, never a lone later one', async () => {
    const text = await kept('called the plumber on Monday (2026-12-14).', plumberInput());
    expect(text).toContain('on Monday (2026-12-14 or 2026-12-21)');
    expect(text).not.toContain('on Monday (2026-12-21)');
  });
});
