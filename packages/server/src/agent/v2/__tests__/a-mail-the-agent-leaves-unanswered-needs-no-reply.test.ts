// Answering mail is the agent's choice: a mail from an approved sender (an automatic reply among them) that the agent
// leaves unanswered gets no must-answer call, no card, no email and no later turn. The owner's own mail that his
// provider confirmed stays owed like his texts. Driven through the real mail record and the real turn entry.
import { describe, it, expect, beforeEach, vi } from 'vitest';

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
import type { OwnerEmailOutcome } from '../../../services/mail-owner-intake.js';
import { AGENT, cards, db, forcedCalls, freshDesk, model } from './helpers/scripted-turn.js';

const OWNER = 'owner@example.com';
const VIEW = { id: 'ms-agent', kind: 'agent' as const, email: 'agent@example.com', enabled: true, connected: true, watchEmail: true, services: { outlook: true } };

/** One mail to the agent's mailbox from `from`, recorded as the watcher records it. */
async function mailArrives(from: string, subject: string, owner: OwnerEmailOutcome = { state: 'none' }): Promise<void> {
  const mail: MailItem = {
    id: `mail-${subject.length}`, threadRoot: `thread-${subject.length}`, from: `Someone <${from}>`, fromAddr: from, subject,
    date: '2026-11-20', snippet: 'I am away from the office until Monday.', receivedAt: Date.now(),
    addressing: { to: [{ address: VIEW.email }], cc: [], placement: 'to', authenticationResults: [] } as never,
    owner: async () => owner,
  };
  expect(await recordMail({ name: 'outlook', company: 'Microsoft' }, VIEW, mail)).toBe('wakes');
}
const emails = (): number => (db().prepare("SELECT COUNT(*) AS n FROM deliveries WHERE channel = 'email'").get() as { n: number }).n;
const request = (): string => (db().prepare("SELECT state FROM work WHERE kind = 'ask'").get() as { state: string }).state;
const toldToWrite = (): boolean => db().prepare("SELECT 1 FROM messages WHERE content LIKE '%Write it now%'").get() !== undefined;

beforeEach(() => {
  freshDesk(runMigrations);
  db().prepare("INSERT INTO microsoft_accounts (id, kind, position, email, connected, watch_email, send_email) VALUES (?, 'agent', 0, ?, 1, 1, 1)").run(VIEW.id, VIEW.email);
  db().prepare('INSERT INTO config (key, value) VALUES (?, ?)')
    .run(`outlook_approved_senders_${VIEW.id}`, JSON.stringify([{ address: OWNER, name: 'Owner' }, { address: 'pat@example.com', name: 'Pat' }]));
});

describe('a mail the agent leaves unanswered needs no reply', () => {
  for (const [who, from, subject] of [
    ['an approved sender', 'pat@example.com', 'Lunch next week?'],
    ['an automatic reply from the owner\'s own address', OWNER, 'Automatic reply: Tomorrow brief'],
  ] as const) {
    it(`${who}: no must-answer call, no card, no email, and no later turn`, async () => {
      await mailArrives(from, subject);
      await runV2Turn(AGENT);
      expect(model.calls, 'one call, no silent retry').toHaveLength(1);
      expect(forcedCalls()).toBe(0);
      expect(toldToWrite()).toBe(false);
      expect(cards()).toEqual([]);
      expect(emails()).toBe(0);
      expect(request()).toBe('abandoned');
      expect(dueOf(AGENT), 'nothing wakes the agent for it again').toEqual({ now: false, next: null });
      expect(personsWaiting(AGENT)).toBe(0);
    });
  }

  it('the owner\'s own mail that his provider confirmed still gets the must-answer call', async () => {
    await mailArrives(OWNER, 'Can you book the room?', { state: 'confirmed', words: 'Can you book the room?', reread: true });
    await runV2Turn(AGENT);
    expect(forcedCalls()).toBe(1);
    expect(toldToWrite()).toBe(true);
    expect(request(), 'still owed: served again').toBe('open');
  });
});
