// The owner's standing instruction is in the summary word for word whatever the summary model writes: the
// engine grounds a cite of any spelling (`cmt:#N`, `said:#N`) against the input's `said:#N` and pastes his
// stored words itself, so a weak model's odd cite spelling cannot leave his words out.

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

const AGENT = 'agent-standing-instruction';
const MODEL = 'test-summary-writer';
const CONTACT = '+12025550100';
const INSTRUCTION = 'From now on, send invoices as PDF.';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Standing Instruction', 'idle')").run(AGENT);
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

describe('the owner’s standing instruction survives any summary', () => {
  it('a model that cites the owner’s row as cmt:#N still yields his words word for word', async () => {
    const seq = storeOwner(INSTRUCTION, 'owner-1');
    script.push({ content: `The owner asked for PDF invoices [cmt:#${seq}].`, stopReason: 'end_turn' });
    const res = await generateSummary({ content: longTalk(inputLine(seq, INSTRUCTION)), depth: 0, targetTokens: 500, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).toContain(`${OWNER_WORDS_MARK}${INSTRUCTION}")`);
    expect(res.text).not.toContain('cmt:#');
  });

  it('a model that cites the owner’s row with the right said:#N yields his words exactly once', async () => {
    const seq = storeOwner(INSTRUCTION, 'owner-1');
    script.push({ content: `The owner asked for PDF invoices [said:#${seq}].`, stopReason: 'end_turn' });
    const res = await generateSummary({ content: longTalk(inputLine(seq, INSTRUCTION)), depth: 0, targetTokens: 500, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).toBe(`The owner asked for PDF invoices [${OWNER_WORDS_MARK}${INSTRUCTION}")].`);
  });

  it('a model that writes no cite at all gets his standing instruction on an added line', async () => {
    const seq = storeOwner(INSTRUCTION, 'owner-1');
    script.push({ content: 'The owner asked for PDF invoices.', stopReason: 'end_turn' });
    const res = await generateSummary({ content: longTalk(inputLine(seq, INSTRUCTION)), depth: 0, targetTokens: 500, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text.split('\n')).toContain(`The owner's standing instruction ${OWNER_WORDS_MARK}${INSTRUCTION}")`);
  });

  it('a depth-1 merge that drops the input’s quote brings it back on an added line', async () => {
    script.push({ content: 'Merged: one request was noted.', stopReason: 'end_turn' });
    const input = `<summary id="s1" depth="0" conversation="owner chat" earliest="Oct 1, 2026, 09:00 AM" latest="Oct 1, 2026, 10:00 AM">\nPreference: ${OWNER_WORDS_MARK}${INSTRUCTION}")\n</summary>`;
    const res = await generateSummary({ content: input, depth: 1, targetTokens: 1000, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text.split('\n')).toContain(`The owner's words ${OWNER_WORDS_MARK}${INSTRUCTION}")`);
  });

  it('the owner’s plain small talk the model cites by nothing is not added', async () => {
    const seq = storeOwner('Thanks, that is all for today.', 'owner-1');
    script.push({ content: 'Small talk only; nothing was asked.', stopReason: 'end_turn' });
    const res = await generateSummary({ content: longTalk(inputLine(seq, 'Thanks, that is all for today.')), depth: 0, targetTokens: 500, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).not.toContain(OWNER_WORDS_MARK);
  });

  it('a contact’s from-now-on line is never added as the owner’s words', async () => {
    insertMessage({
      id: 'contact-1', agentId: AGENT, role: 'user', content: 'from now on, call me Sam', turnNumber: 2,
      channel: 'imessage', senderId: CONTACT, authorized: true,
      inboundMeta: JSON.stringify({ channel: 'imessage', relation: 'known_contact', sender: CONTACT, authorized: true }),
    } as never);
    const seq = seqOf('contact-1');
    script.push({ content: 'A contact asked to be called Sam.', stopReason: 'end_turn' });
    const res = await generateSummary({ content: longTalk(`[CONTACT · ${CONTACT} · said:#${seq}] from now on, call me Sam`), depth: 0, targetTokens: 500, agentId: AGENT, modelId: MODEL });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.text).not.toContain(OWNER_WORDS_MARK);
    expect(res.text).not.toContain('from now on');
  });
});
