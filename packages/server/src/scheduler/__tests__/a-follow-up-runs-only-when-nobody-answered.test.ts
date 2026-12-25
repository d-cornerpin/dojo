// "Remind me on Friday only if they have not answered": the conversation is read on the day, and a run starts only
// when the person wrote nothing in it since the mail.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));

interface Mail { from: string; at: string; auto?: 'auto-replied' | 'auto-generated' }
let thread: Mail[] = [];
let down = false;
const message = (m: Mail, i: number) => ({
  id: `m${i}`, threadId: 't1', internalDate: String(Date.parse(m.at) + 400), snippet: 'hi',
  payload: { headers: [{ name: 'From', value: `Someone <${m.from}>` }, { name: 'Subject', value: 'The quote' }, { name: 'Date', value: new Date(m.at).toUTCString() },
    ...(m.auto ? [{ name: 'Auto-Submitted', value: m.auto }] : [])] },
});
vi.mock('../../google/client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../google/client.js')>()),
  googleRead: async (raw: string) => {
    if (down) return { ok: false, error: 'sign-in expired' };
    const url = new URL(raw);
    if (url.pathname.endsWith('/threads/t1')) return { ok: true, data: { messages: thread.map(message) } };
    if (url.pathname.endsWith('/messages/m0')) return { ok: true, data: message(thread[0]!, 0) };
    return { ok: true, data: url.searchParams.get('q') === 'in:sent to:client@example.com subject:(quote)' ? { messages: [{ id: 'm0', threadId: 't1' }] } : {} };
  },
}));
vi.mock('../../microsoft/client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../microsoft/client.js')>()),
  msGraphRead: async (endpoint: string) => {
    const e = decodeURIComponent(endpoint);
    if (e.startsWith('me/mailFolders/sentitems/messages?$search="to:tenant@example.com"')) {
      return { ok: true, data: { value: [{ id: 'o0', conversationId: 'c1', subject: 'The lease', receivedDateTime: '2026-03-02T09:00:00Z' }] } };
    }
    if (e.startsWith("me/messages?$filter=conversationId eq 'c1'")) {
      return { ok: true, data: { value: thread.map((m, i) => ({ id: `o${i}`, isDraft: false, receivedDateTime: m.at, from: { emailAddress: { address: m.from } } })) } };
    }
    return { ok: true, data: {} };
  },
}));
const box = await import('./helpers/missed-runs-box.js');
const { watchChainSettled, onTaskRunComplete } = await import('../runner.js');
const { standingOwnerNotices } = await import('../../healer/owner-notice-kinds.js');
const { insertGoogleAccount } = await import('../../google/accounts.js');
const { insertMicrosoftAccount } = await import('../../microsoft/accounts.js');

beforeAll(() => { box.openBox(); insertGoogleAccount({ kind: 'agent', email: 'agent@example.com', connected: true }); insertMicrosoftAccount({ kind: 'agent', email: 'agent@example.org', connected: true }); });
afterAll(() => box.closeBox());
beforeEach(() => { down = false; thread = [{ from: 'agent@example.com', at: '2026-03-02T09:00:00Z' }]; });

const FRIDAY = '2026-03-06T09:00:00Z';
const checkAt = async (iso: string): Promise<void> => { box.at(iso); await box.checkScheduledTasks(); await watchChainSettled(); };
const open = (what: string, more: Record<string, unknown> = {}) => {
  box.at('2026-03-02T10:00:00Z');
  return box.call('work_open', { kind: 'reminder', what, when: FRIDAY, watch: { kind: 'no_reply', person: 'Client@example.com', subject: 'Re: Fwd: quote' }, ...more });
};
const followUp = async (what: string): Promise<string> => {
  const made = await open(what);
  expect(made.isError, made.content).toBeFalsy();
  expect(made.content).toContain('Runs only if client@example.com has not answered the mail "The quote" by then');
  return /task_id=([\w-]+)/.exec(made.content)![1]!;
};
const row = (id: string) => box.db().prepare('SELECT state, schedule_status, next_run_at FROM work WHERE id = ?').get(id);

describe('a follow-up runs only when nobody answered', () => {
  it('runs on the day, once, when only automatic mail came', async () => {
    const id = await followUp('Chase the quote');
    thread.push({ from: 'client@example.com', at: '2026-03-02T09:01:00Z', auto: 'auto-replied' }, { from: 'client@example.com', at: '2026-03-02T09:02:00Z', auto: 'auto-generated' });
    await checkAt('2026-03-05T09:00:00Z');
    expect(box.runsOf(id)).toBe(0);
    await checkAt(FRIDAY);
    expect(box.runsOf(id)).toBe(1);
    expect(box.triggers().at(-1)).toContain('"The quote". Written there since: client@example.com (automatic), client@example.com (automatic).');
    await onTaskRunComplete(id, 'complete', 'told the owner');
    expect(row(id)).toMatchObject({ schedule_status: 'completed', next_run_at: null });
  });

  it('ends without a run when they answered', async () => {
    const id = await followUp('Chase the quote, answered');
    thread.push({ from: 'client@example.com', at: '2026-03-04T12:00:00Z' });
    await checkAt(FRIDAY);
    expect(box.runsOf(id)).toBe(0);
    await vi.waitFor(() => expect(row(id)).toMatchObject({ state: 'abandoned', schedule_status: 'completed', next_run_at: null }));
  });

  it('reads an Outlook conversation the same way, and says when another mailbox could not be searched', async () => {
    const watch = { kind: 'no_reply', person: 'tenant@example.com' };
    const id = (made: { content: string }): string => /task_id=([\w-]+)/.exec(made.content)![1]!;
    down = true;
    const made = await open('Chase the lease', { watch });
    expect(made.content).toContain('sign-in expired. A newer mail to them there was not seen.');
    const silent = id(made);
    await checkAt(FRIDAY);
    expect(box.runsOf(silent)).toBe(1);
    const answered = id(await open('Chase the lease again', { watch }));
    thread.push({ from: 'Tenant@example.com', at: '2026-03-03T09:00:00Z' });
    await checkAt(FRIDAY);
    expect(box.runsOf(answered)).toBe(0);
  });

  it('a mailbox that cannot be read on the day is told and tried again, never taken for silence', async () => {
    const id = await followUp('Chase the quote, unreadable');
    down = true;
    await checkAt(FRIDAY);
    expect(box.runsOf(id)).toBe(0);
    expect(standingOwnerNotices().find((c) => c.cardKey === `routine:${id}`)?.words).toContain('sign-in expired');
    down = false;
    await checkAt('2026-03-06T09:15:00Z');
    expect(box.runsOf(id)).toBe(1);
  });

  it('saves nothing without a day, or when no such mail was sent', async () => {
    const count = () => (box.db().prepare('SELECT COUNT(*) AS n FROM work').get() as { n: number }).n;
    const before = count();
    expect((await open('No day', { when: undefined })).content).toContain('needs the day to look');
    expect((await open('No mail', { watch: { kind: 'no_reply', person: 'other@example.com' } })).content).toContain('no sent mail to other@example.com was found');
    expect(count()).toBe(before);
  });
});
