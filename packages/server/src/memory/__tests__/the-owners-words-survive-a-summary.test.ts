// The engine, never the model, pastes the owner's own words into a summary: the model leaves a cite
// (`said:#N`, the owner's message seq), and the engine replaces it with the stored words; the summary's door
// (`summarize.ts`) redacts the finished text. A cite the engine cannot ground (not the owner's row, or not in
// the input) is removed; the line stays.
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
import { REDACTED_CREDENTIAL } from '../../credentials/secret-values.js';
import { pasteOwnerWords, OWNER_WORDS_MARK } from '../summary-owner-words.js';
import { buildLeafSummaryInput } from '../compaction.js';
import { getMessagesByIds } from '../store.js';
import { generateSummary } from '../summarize.js';
import { estimateTokens } from '../budget.js';
import { longTalk } from './helpers/long-talk.js';
import type { Message } from '@dojo/shared';

const AGENT = 'agent-owner-words';
const CONTACT = '+12025550100';
/** The secret shape the redaction tests of `src/inspect` already use; synthetic, never real. */
const GH = `ghp_${'x1Y2z3'.repeat(6)}`;

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Owner Words', 'idle')").run(AGENT);
  script.length = 0;
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const seqOf = (id: string): number =>
  (mockDb.current!.prepare('SELECT seq FROM messages WHERE id = ?').get(id) as { seq: number }).seq;
const storeOwner = (content: string, id: string): number => {
  insertMessage({ id, agentId: AGENT, role: 'user', lane: 'owner', content, senderId: 'owner', channel: 'dashboard' });
  return seqOf(id);
};
/** The input line the summaries are handed: the label the assembler gives a row, with its cite. */
const inputLine = (seq: number, words: string): string =>
  `[USER · the owner · Oct 1, 2026, 09:00 AM UTC · said:#${seq}] ${words}`;

describe('the owner’s own words survive a summary', () => {
  it('a cite of the owner’s row, in the input, is replaced by his exact words', () => {
    const seq = storeOwner('From now on, send invoices as PDF.', 'owner-1');
    const out = pasteOwnerWords(`Preference: said:#${seq}`, inputLine(seq, 'From now on, send invoices as PDF.'), AGENT);
    expect(out).toBe(`Preference: ${OWNER_WORDS_MARK}From now on, send invoices as PDF.")`);
    expect(out).not.toContain('said:#');
  });

  it('a number of the owner’s own, written like a cite, stays', () => {
    const text = 'The contact paid invoice:#1042 on 2026-12-01.';
    expect(pasteOwnerWords(text, '[USER] paid invoice:#1042', AGENT, true)).toBe(text);
  });

  it('a cite of the agent’s own assistant row is removed and the line stays', () => {
    insertMessage({ id: 'agent-1', agentId: AGENT, role: 'assistant', content: 'Acknowledged.', lane: 'owner', channel: 'dashboard' });
    const seq = seqOf('agent-1');
    const out = pasteOwnerWords(`The agent answered: said:#${seq}`, inputLine(seq, 'Acknowledged.'), AGENT);
    expect(out).toBe('The agent answered:');
    expect(out).not.toContain('word for word');
  });

  it('a cite of a contact’s row is removed and the line stays', () => {
    insertMessage({
      id: 'contact-ask', agentId: AGENT, role: 'user', content: 'Is the garden party still on Saturday?', turnNumber: 2,
      channel: 'imessage', senderId: CONTACT, authorized: true,
      inboundMeta: JSON.stringify({ channel: 'imessage', relation: 'known_contact', sender: CONTACT, authorized: true }),
    } as never);
    const seq = seqOf('contact-ask');
    const out = pasteOwnerWords(`A contact asked: said:#${seq}`, `[CONTACT · ${CONTACT} · said:#${seq}] Is the garden party still on Saturday?`, AGENT);
    expect(out).toBe('A contact asked:');
    expect(out).not.toContain('word for word');
  });

  it('a cite whose row is the owner’s but whose number is not in the input is removed', () => {
    const seq = storeOwner('From now on, send invoices as PDF.', 'owner-1');
    const out = pasteOwnerWords(`Preference: said:#${seq}`, 'The summary the engine was given holds no cite.', AGENT);
    expect(out).toBe('Preference:');
  });

  it('a cite said:#12 does not count on the input’s said:#123', () => {
    for (let i = 1; i <= 123; i++) storeOwner(`filler ${i}`, `filler-${i}`);
    const out = pasteOwnerWords(`Preference: said:#12 noted`, `The input line reads said:#123 in it.`, AGENT);
    expect(out).toBe('Preference: noted');
  });

  it('an over-long owner message is pasted as its first 300 characters and a pointer to the row', () => {
    const long = 'word '.repeat(180);   // 900 characters
    const seq = storeOwner(long, 'owner-long');
    const out = pasteOwnerWords(`Preference: said:#${seq}`, inputLine(seq, long), AGENT);
    expect(out).toBe(`Preference: ${OWNER_WORDS_MARK}${long.slice(0, 300)}..." history_get id=owner-long)`);
  });

  it('a row stored as a block array is pasted from its text blocks only', () => {
    const blocks = JSON.stringify([
      { type: 'text', text: 'From now on, send invoices as PDF.' },
      { type: 'image', source: { media_type: 'image/png', data: 'aGVsbG8=' } },
    ]);
    const seq = storeOwner(blocks, 'owner-blocks');
    const out = pasteOwnerWords(`Preference: said:#${seq}`, inputLine(seq, blocks), AGENT);
    expect(out).toBe(`Preference: ${OWNER_WORDS_MARK}From now on, send invoices as PDF.")`);
  });

  it('a quote an earlier summary brought is kept only when the input holds those words', () => {
    const input = `${OWNER_WORDS_MARK}send invoices as PDF")`;
    const out = pasteOwnerWords(
      `First: ${OWNER_WORDS_MARK}send invoices as PDF")\nSecond: ${OWNER_WORDS_MARK}send invoices as a spreadsheet")`,
      input, AGENT,
    );
    expect(out).toBe(`First: ${OWNER_WORDS_MARK}send invoices as PDF")\nSecond:`);
  });
});

// The engine gives the owner's own row a cite (`said:#<its seq>`) in the summariser's input, so the model can
// leave it in a summary and the engine pastes his stored words in its place. The cite holds no `]`: the
// rebuild's role-tag stripper ends the tag at the first one.
describe('the owner’s row wears its cite in the summariser’s input', () => {
  it('the owner’s row carries said:#<its seq> in its tag; the agent’s rows carry none', () => {
    const seq = storeOwner('From now on, send invoices as PDF.', 'owner-1');
    insertMessage({ id: 'assistant-1', agentId: AGENT, role: 'assistant', content: 'Acknowledged.', lane: 'owner', channel: 'dashboard' });
    insertMessage({ id: 'tool-1', agentId: AGENT, role: 'tool', content: 'a tool result', lane: 'owner', channel: 'dashboard' });
    const input = buildLeafSummaryInput(getMessagesByIds(['owner-1', 'assistant-1', 'tool-1']));
    expect(input).toContain(`said:#${seq}`);
    expect(input.match(/said:#/g)).toHaveLength(1);
  });

  it('an owner Message built by hand, with no number, carries no cite', () => {
    const hand = {
      id: 'hand-1', agentId: AGENT, role: 'user', content: 'From now on, send invoices as PDF.',
      tokenCount: null, modelId: null, cost: null, latencyMs: null, createdAt: '2026-10-01 09:00:00',
      origin: { kind: 'user', relation: 'owner', channel: 'dashboard', senderName: null, senderId: null, threadId: null, intent: null, authorized: true },
    } as Message;
    expect(buildLeafSummaryInput([hand])).not.toContain('said:#');
  });

  it('the owner’s row tag still ends at the first ] (no bracket was added inside it)', () => {
    const seq = storeOwner('From now on, send invoices as PDF.', 'owner-1');
    const line = buildLeafSummaryInput(getMessagesByIds(['owner-1'])).split('\n').find(l => l.startsWith('[USER'));
    const tag = line!.slice(1, line!.indexOf(']'));
    expect(tag).toContain(`said:#${seq}`);
  });
});

describe('generateSummary pastes the owner’s words into the summary it keeps', () => {
  const MODEL = 'test-summary-writer';

  it('depth 0: a cite the model leaves is replaced by the stored words, and the count prices the result', async () => {
    const seq = storeOwner('From now on, send invoices as PDF.', 'owner-1');
    insertMessage({ id: 'assistant-1', agentId: AGENT, role: 'assistant', content: 'Acknowledged.', lane: 'owner', channel: 'dashboard' });
    const input = buildLeafSummaryInput(getMessagesByIds(['owner-1', 'assistant-1']));
    script.push({ content: `Preference: said:#${seq}`, stopReason: 'end_turn' });
    const res = await generateSummary({ content: longTalk(input), depth: 0, targetTokens: 500, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).toContain(`${OWNER_WORDS_MARK}From now on, send invoices as PDF.")`);
    expect(res.text).not.toContain('said:#');
    expect(res.tokenCount).toBe(estimateTokens(res.text));
  });

  it('a secret the owner typed is blanked out of the pasted words before the summary is kept', async () => {
    const seq = storeOwner(`My token is ${GH}. Keep it out of the summary.`, 'owner-secret');
    insertMessage({ id: 'assistant-1', agentId: AGENT, role: 'assistant', content: 'Acknowledged.', lane: 'owner', channel: 'dashboard' });
    const input = buildLeafSummaryInput(getMessagesByIds(['owner-secret', 'assistant-1']));
    script.push({ content: `Preference: said:#${seq}`, stopReason: 'end_turn' });
    const res = await generateSummary({ content: longTalk(input), depth: 0, targetTokens: 500, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).not.toContain(GH);
    expect(res.text).toBe(`Preference: ${OWNER_WORDS_MARK}My token is ${REDACTED_CREDENTIAL}. Keep it out of the summary.")`);
  });

  it('a quote of a whole owner row survives the day the engine wrote beside his phrase in the input', async () => {
    storeOwner("let's meet next Friday to go over the numbers", 'owner-friday');
    insertMessage({ id: 'assistant-1', agentId: AGENT, role: 'assistant', content: 'Acknowledged.', lane: 'owner', channel: 'dashboard' });
    const input = buildLeafSummaryInput(getMessagesByIds(['owner-friday', 'assistant-1']));
    const quote = `${OWNER_WORDS_MARK}let's meet next Friday to go over the numbers")`;
    script.push({ content: `He said ${quote}`, stopReason: 'end_turn' });
    const res = await generateSummary({ content: longTalk(input), depth: 0, targetTokens: 500, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).toContain(quote);
  });

  it('depth 0: a cite of no row in the input is removed and its line stays', async () => {
    storeOwner('From now on, send invoices as PDF.', 'owner-1');
    insertMessage({ id: 'assistant-1', agentId: AGENT, role: 'assistant', content: 'Acknowledged.', lane: 'owner', channel: 'dashboard' });
    const input = buildLeafSummaryInput(getMessagesByIds(['owner-1', 'assistant-1']));
    script.push({ content: 'Preference: said:#999999', stopReason: 'end_turn' });
    const res = await generateSummary({ content: longTalk(input), depth: 0, targetTokens: 500, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).toContain('Preference:');
    expect(res.text).not.toContain('said:#');
  });

  it('depth 1: a quote the input holds is kept; one it does not hold is removed, its line stays', async () => {
    const input = `<summary id="s1" depth="0" conversation="owner chat" earliest="Oct 1, 2026, 09:00 AM" latest="Oct 1, 2026, 10:00 AM">\nPreference: ${OWNER_WORDS_MARK}send invoices as PDF")\n</summary>`;
    script.push({
      content: `Preference: ${OWNER_WORDS_MARK}send invoices as PDF")\nSecond: ${OWNER_WORDS_MARK}send invoices as a spreadsheet")`,
      stopReason: 'end_turn',
    });
    const res = await generateSummary({ content: input, depth: 1, targetTokens: 1000, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).toContain(`${OWNER_WORDS_MARK}send invoices as PDF")`);
    expect(res.text).toContain('Second:');
    expect(res.text).not.toContain('send invoices as a spreadsheet');
  });
});
