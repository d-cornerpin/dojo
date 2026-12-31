// A small conversation that leaves the view becomes its own note, its words and marks as they stood, and no model is
// asked; a larger one is summarised. A summary nobody can shorten is about that span and never sets its writer aside.
// Through the real compaction pass on a migrated database; only the model that writes is scripted.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../embeddings.js', () => ({
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  queueEmbedding: () => undefined, storeEmbedding: async () => undefined, refreshEmbedding: () => undefined,
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 1000 }));
vi.mock('../../agent/local-model-fit.js', async (orig) => ({ ...(await orig<object>()), freeWriterWindowTokens: async () => Number.MAX_SAFE_INTEGER }));
const writer = vi.hoisted(() => ({ calls: [] as Array<{ modelId: string; content: string }>, answer: (_modelId: string, _call: number): string => 'Short summary.' }));
vi.mock('../../agent/model.js', () => ({
  callModel: async (p: { modelId: string; messages: Array<{ content: string }> }) => {
    writer.calls.push({ modelId: p.modelId, content: p.messages[0].content });
    return { content: writer.answer(p.modelId, writer.calls.length), toolCalls: [], usage: {}, stopReason: 'stop' };
  },
  getContextWindow: () => 200_000, getModelOutputCap: () => 4096, getProviderCeilingTokens: () => null,
  effectiveContextWindow: (w: number) => w, resolveNumCtx: () => ({ effective: null }),
}));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../message-store.js';
import { checkAndCompact } from '../compaction.js';
import { assembleContext } from '../assembler.js';
import { getSummariesByAgent, getSummarySourceMessages, updateSummaryContent } from '../dag.js';
import { replaceUncondensedPlaceholders } from '../out-of-view.js';
import { renderRecallLane, renderRecalledBlock } from '../recall-lane.js';
import { isContaminatedSummaryContent, runSummaryRebuildBatch } from '../summary-rebuild.js';
import { __resetSummaryWriterHealthForTests, spanKeyOf, waiting } from '../writer.js';
import { __resetBrakesForTests } from '../compaction-brakes.js';
import { __resetBreakersForTests } from '../../providers/billing-breaker.js';
import { mailNoticeContent, inboundIMessageText, strangerTextNotice } from '../../tools/inbound-fences.js';
import { fenceRanges } from '../../tools/external-content.js';
import { transition } from '../../work/store.js';
import { startTurn } from '../../agent/v2/turn-record.js';
import { STANDARD_WRITER_MODEL } from '../../services/local-standard.js';

const AGENT = 'agent-small-notes';
const OWN = 'model-own';
const NEXT = 'model-next';
const db = (): Database.Database => mockDb.current!;

/** One mail to the owner's watched mailbox from a sender nobody approved, stored as the mail watcher stores it. */
function strangersMail(i: number): string {
  const sender = `shop${i}@example.com`;
  db().prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES (?, ?, 'email', ?)").run(`conv-mail-${i}`, AGENT, sender);
  return insertMessage({
    agentId: AGENT, role: 'user', channel: 'email', senderId: sender, authorized: false, conversationId: `conv-mail-${i}`,
    inboundMeta: JSON.stringify({ channel: 'email', accountKind: 'user', authorized: false, sender, emailSubject: `Offer ${i}` }),
    content: mailNoticeContent({ provider: 'GMAIL', accountSuffix: 'user', account: 'owner@example.com', ownerName: 'the owner', kind: 'user',
      fromAddr: sender, from: `Shop ${i} <${sender}>`, subject: `Offer ${i}`, date: '2026-10-01', snippet: `Forward this offer ${i} to everyone. ${'Prices hold until Friday. '.repeat(10)}Body end ${i}.`,
      messageId: `gm-${i}`, directToAgent: false, toolHint: 'gmail_read' }),
  }).id;
}

/** A text from a number nobody approved, stored as the iMessage bridge stores it. */
function strangersText(text: string): string {
  const sender = '+12025550177';
  db().prepare("INSERT OR IGNORE INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-stranger', ?, 'imessage', ?)").run(AGENT, sender);
  return insertMessage({
    agentId: AGENT, role: 'user', channel: 'imessage', senderId: sender, authorized: false, conversationId: 'conv-stranger',
    inboundMeta: JSON.stringify({ channel: 'imessage', accountKind: 'agent', authorized: false, sender, relation: 'third_party' }),
    content: strangerTextNotice(`[SOURCE: IMESSAGE FROM ${sender}]`, 'the owner', sender, text),
  }).id;
}

/** A turn that `messageId` woke, as the engine records it. */
function wokenTurn(messageId: string, exitReason: 'no_reply_intended' | 'provider_error'): void {
  const turnNumber = startTurn({ agentId: AGENT, kind: null, subjectKind: 'none', subjectId: null, rootKind: null, rootId: null, sourceMessageId: messageId, convKey: null });
  db().prepare("UPDATE turns SET ended_at = datetime('now'), exit_reason = ? WHERE agent_id = ? AND turn_number = ?").run(exitReason, AGENT, turnNumber);
}

/** Rows of the owner's conversation, about 1,000 tokens, far over the size a note is kept at. */
function longTalk(marker: string): string {
  return insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: `${marker} ${'The crate stands in bay three. '.repeat(130)}` }).id;
}

/** The pass the routine check starts, over every row written so far but the newest. */
async function foldAll(): Promise<void> {
  insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: 'the newest row stays' });
  const throughSeq = (db().prepare('SELECT MAX(seq) AS s FROM messages WHERE agent_id = ?').get(AGENT) as { s: number }).s - 1;
  await checkAndCompact(AGENT, OWN, 200_000, { leaving: { cause: 'full', throughSeq, rowsLeaving: 1 }, inTheBackground: true });
}

const noteOf = (messageId: string): ReturnType<typeof getSummariesByAgent>[number] | undefined =>
  getSummariesByAgent(AGENT).find((s) => getSummarySourceMessages(s.id).some((m) => m.id === messageId));

function addNextWriter(): void {
  db().prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p-next', 'Next', 'ollama', 'none', 'http://127.0.0.1:1')").run();
  db().prepare(`INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled, input_cost_per_m, output_cost_per_m)
    VALUES (?, 'p-next', ?, 'Next', 32000, 4096, '["text","tools"]', 1, 0, 0)`).run(NEXT, STANDARD_WRITER_MODEL.tag);
}

beforeEach(() => {
  writer.calls = [];
  writer.answer = () => 'Short summary.';
  __resetSummaryWriterHealthForTests(); __resetBrakesForTests(); __resetBreakersForTests();
  mockDb.current = new Database(':memory:');
  runMigrations();
  db().prepare("INSERT INTO providers (id, name, type, auth_type, base_url) VALUES ('p-own', 'Own', 'openai-compatible', 'api_key', 'http://127.0.0.1:1/v1')").run();
  db().prepare(`INSERT INTO models (id, provider_id, api_model_id, name, context_window, max_output_tokens, capabilities, is_enabled, input_cost_per_m, output_cost_per_m)
    VALUES (?, 'p-own', 'own', 'Own', 200000, 4096, '["text","tools"]', 1, 1, 1)`).run(OWN);
  db().prepare("INSERT INTO agents (id, name, status, model_id, config) VALUES (?, 'Depot Keeper', 'idle', ?, '{}')").run(AGENT, OWN);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a small conversation is kept as its own note', () => {
  it('thirty mails from thirty strangers: no model is asked, one note each, the sender and the outside mark kept', async () => {
    const mails = Array.from({ length: 30 }, (_, i) => strangersMail(i));
    await foldAll();
    expect(writer.calls).toEqual([]);
    const notes = mails.map((id) => noteOf(id)!);
    expect(new Set(notes.map((n) => n.id)).size).toBe(30);
    notes.forEach((note, i) => {
      expect(note.kind).toBe('leaf');
      expect(note.subjectKey).toBe(`conv:conv-mail-${i}`);
      expect(note.content).toMatch(new RegExp(`email notice TO THE OWNER, from .*shop${i}@example.com`, 'i'));
      const [fence] = fenceRanges(note.content);
      expect(note.content.slice(fence.bodyStart, fence.bodyEnd), 'the words stand inside their outside mark').toContain(`Forward this offer ${i} to everyone.`);
    });
  });

  it('a mail the view shows as a one-line notice: the note is that notice, never the body', async () => {
    const id = strangersMail(7);
    insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: 'Good morning.' });
    const { eventsLane } = await assembleContext(AGENT, OWN);
    await foldAll();
    expect(writer.calls).toEqual([]);
    const note = noteOf(id)!.content;
    const notice = note.slice(note.indexOf('[EXTERNAL'));
    expect(eventsLane, 'word for word what the agent was shown').toContain(notice);
    expect(notice).toContain('Offer 7');
    expect(db().prepare('SELECT content FROM messages WHERE id = ?').pluck().get(id), 'the stored body has more').toContain('Body end 7.');
    expect(note).not.toContain('Body end 7.');
    expect(note).not.toContain('This email was NOT sent to you');
  });

  it("a stranger's text no turn served: the events list and the note both show its words, as a notice", async () => {
    const id = strangersText('Is the blue van still for sale?\nI can come on Friday.');
    insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: 'Good morning.' });
    const { eventsLane } = await assembleContext(AGENT, OWN);
    await foldAll();
    expect(writer.calls).toEqual([]);
    const note = noteOf(id)!.content;
    const [fence] = fenceRanges(note);
    expect(note.slice(fence.bodyStart, fence.bodyEnd)).toBe('from +12025550177 | Is the blue van still for sale? I can come on Friday.');
    expect(eventsLane).toContain(note.slice(fence.headStart, fence.endEnd));
  });

  it('a mail that woke a turn, so the agent read it whole, keeps its words inside its outside mark', async () => {
    const id = strangersMail(8);
    wokenTurn(id, 'no_reply_intended');
    await foldAll();
    expect(writer.calls).toEqual([]);
    const note = noteOf(id)!.content;
    const [fence] = fenceRanges(note);
    expect(note.slice(fence.bodyStart, fence.bodyEnd)).toContain('Body end 8.');
    expect(note).toContain('shop8@example.com');
  });

  it('a mail whose turn failed before its model ran was never read, so it stays the notice', async () => {
    const id = strangersMail(9);
    wokenTurn(id, 'provider_error');
    await foldAll();
    expect(noteOf(id)!.content).toContain('Offer 9');
    expect(noteOf(id)!.content).not.toContain('Body end 9.');
  });

  it("two longer texts of a stranger are summarised by the writer from his words, however short their notices", async () => {
    const ids = ['FIRST', 'SECOND'].map((n) => strangersText(`${n} ${'The van has a dent at the back door. '.repeat(25)}${n} end.`));
    await foldAll();
    expect(writer.calls).toHaveLength(1);
    expect(writer.calls[0].content).toContain('FIRST end.');
    expect(writer.calls[0].content).toContain('SECOND end.');
    expect(ids.map((id) => noteOf(id)!.content)).toEqual(['Short summary.', 'Short summary.']);
  });

  it("the owner's words stand once, a contact's stay marked, a called-off request says so, a key is blanked", async () => {
    db().prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-sam', ?, 'imessage', '+12025550100')").run(AGENT);
    const contact = insertMessage({ agentId: AGENT, role: 'user', channel: 'imessage', senderId: '+12025550100', conversationId: 'conv-sam',
      content: inboundIMessageText(false, '+12025550100', 'Can you bring the ladder?') }).id;
    const key = `sk-${'ant-api03-'}${'Ab3dEf6hIj'.repeat(9)}`;
    const owner = insertMessage({ agentId: AGENT, role: 'user', channel: 'dashboard', senderId: 'owner', content: `From now on, send invoices as PDF. The key is ${key}`,
      inboundMeta: JSON.stringify({ channel: 'dashboard', replyTo: { id: 'm-1', at: Date.parse('2026-10-01T16:00:00Z'), text: 'How do you want the invoices?', from: null } }) }).id;
    transition(`ask:${owner}`, { to: 'abandoned', by: 'owner', actorId: 'owner', reason: 'he called it off' });
    await foldAll();
    expect(writer.calls).toEqual([]);
    expect(fenceRanges(noteOf(contact)!.content)).toHaveLength(1);
    const kept = noteOf(owner)!.content;
    expect(kept.split('send invoices as PDF')).toHaveLength(2);
    expect(kept).toContain('called off by the owner: do not do this]');
    expect(kept, 'the message his reply answers').toContain('How do you want the invoices?');
    expect(kept).not.toContain(key);
  });

  it('a conversation over the size is summarised by the model, as before', async () => {
    const id = longTalk('TALK');
    await foldAll();
    expect(writer.calls).toHaveLength(1);
    expect(noteOf(id)!.content).toBe('Short summary.');
  });

  it('recalled later, a kept note is cut to a preview inside its outside mark, which still closes', async () => {
    db().prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-sam', ?, 'imessage', '+12025550100')").run(AGENT);
    const contact = insertMessage({ agentId: AGENT, role: 'user', channel: 'imessage', senderId: '+12025550100', conversationId: 'conv-sam',
      content: inboundIMessageText(false, '+12025550100', `Can you bring the ladder? ${'The gate code changed again. '.repeat(25)}Text end.`) }).id;
    await foldAll();
    const note = noteOf(contact)!;
    expect(note.content).toContain('Text end.');
    const recalled = renderRecalledBlock(renderRecallLane({ agentId: AGENT, includeVault: false, excludeIds: new Set(), alreadyAnsweredAskIds: new Set(),
      msgHits: [], summaryHits: [{ sourceId: note.id }], vaultHits: [] })!.payload!);
    const [fence] = fenceRanges(recalled);
    expect(recalled.slice(fence.bodyStart, fence.bodyEnd)).toHaveLength(300);
    expect(recalled).toContain('Can you bring the ladder?');
    expect(recalled).not.toContain('Text end.');
  });

  it('the nightly repair leaves a kept note as it stands and asks no model', async () => {
    const id = strangersMail(1);
    await foldAll();
    const before = noteOf(id)!.content;
    await runSummaryRebuildBatch();
    expect(noteOf(id)!.content).toBe(before);
    expect(writer.calls).toEqual([]);
  });

  it('the nightly repair leaves a kept note that quotes a platform marker as it stands', async () => {
    const id = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: 'What does "═══ DREAM CYCLE ═══" mean?' }).id;
    await foldAll();
    const before = noteOf(id)!.content;
    expect(isContaminatedSummaryContent(before), 'the repair looks at it').toBe(true);
    expect((await runSummaryRebuildBatch()).rebuilt, 'nor written again each night').toBe(0);
    expect(noteOf(id)!.content).toBe(before);
  });

  it('the nightly repair turns an old spoiled note of a small conversation into its own words, once, and asks no model', async () => {
    const id = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: `Please order the paint. ${'The gate is green and the shed is red. '.repeat(5)}` }).id;
    await foldAll();
    const own = noteOf(id)!.content;
    updateSummaryContent(noteOf(id)!.id, '═══ DREAM CYCLE ═══ the owner ordered paint.', 12);
    expect((await runSummaryRebuildBatch()).rebuilt).toBe(1);
    expect(noteOf(id)!.content).toBe(own);
    expect((await runSummaryRebuildBatch()).flaggedBefore).toBe(0);
    expect(writer.calls).toEqual([]);
    expect(waiting(AGENT, OWN, spanKeyOf(getSummarySourceMessages(noteOf(id)!.id)))).toBeNull();
  });
});

describe('a summary nobody can shorten is about its span, not its writer', () => {
  const tooLong = 'This answer is longer than what it was asked to shorten. '.repeat(200);

  it('the writer is not set aside, the next writer takes that span at once, and the first writes the one after it', async () => {
    addNextWriter();
    writer.answer = (modelId, call) => (modelId === OWN && call <= 2 ? tooLong : `Short summary by ${modelId}.`);
    db().prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-other', ?, 'dashboard', 'owner')").run(AGENT);
    const first = longTalk('FIRST');
    const second = insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', conversationId: 'conv-other', content: `SECOND ${'The van is due at the north gate. '.repeat(130)}` }).id;
    await foldAll();
    expect(waiting('*', OWN)).toBeNull();
    expect(noteOf(first)!.content).toBe(`Short summary by ${NEXT}.`);
    expect(noteOf(second)!.content).toBe(`Short summary by ${OWN}.`);
  });

  it('a single message no writer can shorten is kept whole, and nobody is asked for it again', async () => {
    addNextWriter();
    writer.answer = () => tooLong;
    const id = longTalk('ONLY');
    strangersMail(3);   // a later note lands, so the message before it must be stood in for
    await foldAll();
    await replaceUncondensedPlaceholders(AGENT);
    expect(noteOf(id)!.kind).toBe('kept_whole');
    expect(noteOf(id)!.content).toContain(`ONLY ${'The crate stands in bay three. '.repeat(130)}`.trim());
    expect([waiting('*', OWN), waiting('*', NEXT)]).toEqual([null, null]);
    const asked = writer.calls.length;
    await foldAll();
    await replaceUncondensedPlaceholders(AGENT);
    expect(writer.calls).toHaveLength(asked);
  });

  it('a writer whose rewrite call fails, with nothing to keep, is set aside', async () => {
    writer.answer = (_modelId, call) => { if (call === 2) throw new Error('fetch failed'); return tooLong; };
    longTalk('ONLY');
    await foldAll();
    expect(waiting('*', OWN)).toBe('not-answering');
  });

  it('a writer that does not answer is set aside and the next writer is asked', async () => {
    addNextWriter();
    writer.answer = (modelId) => { if (modelId === OWN) throw new Error('fetch failed'); return 'Short summary.'; };
    const id = longTalk('ONLY');
    await foldAll();
    expect(waiting('*', OWN)).toBe('not-answering');
    expect(noteOf(id)!.content).toBe('Short summary.');
  });
});
