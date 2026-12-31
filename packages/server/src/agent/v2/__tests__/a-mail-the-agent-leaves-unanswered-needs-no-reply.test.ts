// Answering mail is the agent's choice: a mail from an approved sender (an automatic reply among them) that the agent
// reads for a while and leaves unanswered gets no start-line prompt or hold, no must-answer call, no card, no email, no
// "do not do this" mark and no later turn; so does one whose sender has left the list since, the owner's own automatic
// reply, and the owner's confirmed mail that only copies the agent. His confirmed
// mail to the agent alone stays owed like his texts, with no start line (it cannot reach him by mail).
// Driven through the real mail record and the real turn entry.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => (await import('./helpers/scripted-turn.js')).toolsMock(await orig()));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { runV2Turn } from '../loop.js';
import { runMigrations } from '../../../db/migrations.js';
import { dueOf, personsWaiting } from '../owed.js';
import { recordMail } from '../../../services/mail-record.js';
import type { MailItem } from '../../../services/mail-watcher.js';
import { judgeOwnerEmail, type OwnerEmailOutcome } from '../../../services/mail-owner-intake.js';
import { openAsk } from '../../../work/store.js';
import { LabelFacts } from '../../../memory/row-label.js';
import { AGENT, cards, db, forcedCalls, freshDesk, model, toolsRun } from './helpers/scripted-turn.js';

const OWNER = 'owner@example.com';
const VIEW = { id: 'ms-agent', kind: 'agent' as const, email: 'agent@example.com', enabled: true, connected: true, watchEmail: true, services: { outlook: true } };

/** One mail to the agent's mailbox from `from`, recorded as the watcher records it. */
async function mailArrives(from: string, subject: string, owner: OwnerEmailOutcome = { state: 'none' }, placement: 'to' | 'cc' = 'to'): Promise<void> {
  const mail: MailItem = {
    id: `mail-${subject.length}`, threadRoot: `thread-${subject.length}`, from: `Someone <${from}>`, fromAddr: from, subject,
    date: '2026-11-20', snippet: 'I am away from the office until Monday.', receivedAt: Date.now(), automatic: null, replyTo: [],
    addressing: { to: placement === 'to' ? [{ address: VIEW.email }] : [{ address: 'patron@example.com' }], cc: placement === 'cc' ? [{ address: VIEW.email }] : [],
      placement, authenticationResults: [] } as never,
    owner: async () => owner,
  };
  expect(await recordMail({ name: 'outlook', company: 'Microsoft' }, VIEW, mail)).toBe('wakes');
}
/** The owner's mail as the intake judges it: a DMARC pass from his connected mailbox, plus `extra` headers. */
const ownerJudged = (extra: Array<{ name: string; value: string }>): Promise<OwnerEmailOutcome> => judgeOwnerEmail({
  provider: 'outlook', kind: 'agent', placement: 'to', from: OWNER, deliveryRef: `outlook:${VIEW.id}:${extra.length}`,
  headers: async () => [{ name: 'Authentication-Results', value: 'BN1PR01CA0001.namprd01.prod.outlook.com; dmarc=pass header.from=example.com' },
    { name: 'From', value: OWNER }, { name: 'Message-ID', value: `<m${extra.length}@example.com>` }, ...extra],
  newBody: async () => 'Can you check the times?', isMeeting: async () => false,
});
const approve = (list: Array<{ address: string }>): void => {
  db().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(`outlook_approved_senders_${VIEW.id}`, JSON.stringify(list));
};
const emails = (): number => (db().prepare("SELECT COUNT(*) AS n FROM deliveries WHERE channel = 'email'").get() as { n: number }).n;
const request = (): string => (db().prepare("SELECT state FROM work WHERE kind = 'ask'").get() as { state: string }).state;
const toldToWrite = (): boolean => db().prepare("SELECT 1 FROM messages WHERE content LIKE '%Write it now%'").get() !== undefined;
const toldToSayOnIt = (): boolean => db().prepare("SELECT 1 FROM messages WHERE content LIKE '%has not heard anything from you yet%'").get() !== undefined;
const read = (n: number) => ({ id: `c-${n}`, name: 'outlook_read', arguments: { message_id: `mail-${n}` } });
let skew = 0;
const realNow = Date.now.bind(Date);
afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  freshDesk(runMigrations);
  skew = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
  db().prepare("INSERT INTO microsoft_accounts (id, kind, position, email, connected, watch_email, send_email) VALUES (?, 'agent', 0, ?, 1, 1, 1)").run(VIEW.id, VIEW.email);
  db().prepare("INSERT INTO microsoft_accounts (id, kind, position, email, connected) VALUES ('ms-owner', 'user', 1, ?, 1)").run(OWNER);
  db().prepare('INSERT INTO config (key, value) VALUES (?, ?)')
    .run(`outlook_approved_senders_${VIEW.id}`, JSON.stringify([{ address: OWNER, name: 'Owner' }, { address: 'patron@example.com', name: 'Patron' }]));
});

describe('a mail the agent leaves unanswered needs no reply', () => {
  for (const [who, from, subject] of [
    ['an approved sender', 'patron@example.com', 'Lunch next week?'],
    ['an automatic reply from the owner\'s own address', OWNER, 'Automatic reply: Tomorrow brief'],
  ] as const) {
    it(`${who}: read past 30 seconds, then left: no prompt, hold or must-answer call, no card, no email, no later turn`, async () => {
      await mailArrives(from, subject, from === OWNER ? { state: 'unconfirmed', reason: 'check_failed' } : { state: 'none' });
      model.script.push({ toolCalls: [read(1)], during: () => { skew = 31_000; } }, { toolCalls: [read(2)] }, { toolCalls: [read(3)] });
      await runV2Turn(AGENT);
      expect(toolsRun, 'every read ran: nothing was held for a start line').toHaveLength(3);
      expect(toldToSayOnIt()).toBe(false);
      expect(model.calls, 'no silent retry after the empty answer').toHaveLength(4);
      expect(forcedCalls()).toBe(0);
      expect(toldToWrite()).toBe(false);
      expect(cards()).toEqual([]);
      expect(emails()).toBe(0);
      expect(request()).toBe('abandoned');
      expect(dueOf(AGENT), 'nothing wakes the agent for it again').toEqual({ now: false, next: null });
      expect(personsWaiting(AGENT)).toBe(0);
      const root = (db().prepare("SELECT root_id FROM work WHERE kind = 'ask'").get() as { root_id: string }).root_id;
      expect(new LabelFacts(AGENT).mark({ id: root, role: 'user' } as never), 'no "ended: do not do this" mark').toBe('');
    });
  }

  it('a model that may answer in its reasoning is not asked again about a mail it left', async () => {
    db().prepare("UPDATE models SET api_model_id = 'deepseek-v4-flash'").run();
    await mailArrives('patron@example.com', 'Lunch next week?');
    model.script.push({ toolCalls: [read(1)] }, { reasoningContent: 'Nothing here needs an answer.' });
    await runV2Turn(AGENT);
    expect(model.calls).toHaveLength(2);
    expect(request()).toBe('abandoned');
  });

  // The sender left the approved list after the mail came, so the reply may not go back by mail: the request is still mail.
  for (const [what, from, placement, owner] of [
    ['the owner\'s own out-of-office reply', OWNER, 'to', () => ownerJudged([{ name: 'Auto-Submitted', value: 'auto-replied' }])],
    ['a newsletter', 'news@example.com', 'to', async () => ({ state: 'none' }) as const],
    ['a mail the agent is only copied on', 'patron@example.com', 'cc', async () => ({ state: 'none' }) as const],
  ] as const) {
    it(`${what}, its sender off the list by the turn: one turn, no "Write it now", no "stopped trying" line`, async () => {
      approve([{ address: OWNER }, { address: from }]);
      await mailArrives(from, what, await owner(), placement);
      approve([]);
      await runV2Turn(AGENT);
      expect(model.calls).toHaveLength(1);
      expect(toldToWrite()).toBe(false);
      expect(cards()).toEqual([]);
      expect(request()).toBe('abandoned');
      expect(dueOf(AGENT)).toEqual({ now: false, next: null });
    });
  }

  it('a mail whose sender left the list, read past 30 seconds: no "on it" prompt', async () => {
    await mailArrives('patron@example.com', 'Lunch next week?');
    approve([]);
    model.script.push({ toolCalls: [read(1)], during: () => { skew = 31_000; } }, { toolCalls: [read(2)] });
    await runV2Turn(AGENT);
    expect(toolsRun).toHaveLength(2);
    expect(toldToSayOnIt()).toBe(false);
  });

  it('an approved sender\'s mail the agent ends with [no-reply]: no email goes to them, the request is left by the agent', async () => {
    await mailArrives('patron@example.com', 'Are we still on for Saturday?');
    model.script.push({ content: '[no-reply]' });
    await runV2Turn(AGENT);
    expect(emails()).toBe(0);
    expect(forcedCalls()).toBe(0);
    expect(cards()).toEqual([]);
    expect(request()).toBe('abandoned');
  });

  it('one that landed in the thread while the answer to another was written is left without a question', async () => {
    await mailArrives('patron@example.com', 'Lunch next week?');
    model.script.push({ content: 'Tuesday suits me.', during: () => {
      db().prepare(`INSERT INTO messages (id, agent_id, role, lane, content, channel, sender_id, conversation_id, inbound_meta, created_at)
        SELECT 'mail-late', agent_id, role, lane, 'Bring the plans.', channel, sender_id, conversation_id, inbound_meta, created_at FROM messages WHERE role = 'user'`).run();
      openAsk({ agentId: AGENT, messageId: 'mail-late', conversationId: db().prepare("SELECT conversation_id FROM messages WHERE id = 'mail-late'").pluck().get() as string,
        requesterId: 'patron@example.com', openedAt: Date.now(), title: 'Bring the plans' });
    } });
    await runV2Turn(AGENT);
    db().prepare("UPDATE deliveries SET outcome = 'delivered' WHERE channel = 'email'").run();
    expect(emails()).toBe(1);
    model.script.push({ content: '[no-reply]' });
    await runV2Turn(AGENT);
    expect(model.calls).toHaveLength(2);
    expect(db().prepare("SELECT state FROM work WHERE root_id = 'mail-late'").pluck().get()).toBe('abandoned');
  });

  it('control: the owner\'s confirmed mail asking something, judged from its headers, is still owed', async () => {
    await mailArrives(OWNER, 'Can you check the times?', await ownerJudged([]));
    await runV2Turn(AGENT);
    expect(toldToWrite()).toBe(true);
    expect(request()).toBe('blocked');
  });

  it('the owner\'s confirmed mail that only copies the agent is its choice too', async () => {
    await mailArrives(OWNER, 'Notes from today', { state: 'confirmed', words: 'Notes from today, for the record.', reread: true }, 'cc');
    await runV2Turn(AGENT);
    expect(forcedCalls()).toBe(0);
    expect(cards()).toEqual([]);
    expect(request()).toBe('abandoned');
  });

  it('the owner\'s confirmed mail to the agent alone, left past 30 seconds: no start-line prompt, made to answer, then held with a card that says "you"', async () => {
    await mailArrives(OWNER, 'Can you book the room?', { state: 'confirmed', words: 'Can you book the room?', reread: true });
    model.script.push({ toolCalls: [read(1)], during: () => { skew = 31_000; } }, { toolCalls: [read(2)] });
    await runV2Turn(AGENT);
    expect(toldToSayOnIt()).toBe(false);
    expect(forcedCalls()).toBe(1);
    expect(toldToWrite()).toBe(true);
    expect(request()).toBe('blocked');
    expect(cards()).toEqual([expect.stringContaining('Desk stopped trying to answer you about "Can you book the room?": it wrote no answer, even when asked once more.')]);
  });
});
