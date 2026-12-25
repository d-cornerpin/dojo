// gmail_label takes a Gmail search: the first call tells how many messages match and changes nothing; the same
// call with that number changes every one of them, on every page, and the task's ledger counts them.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current }));
vi.mock('../activity-log.js', () => ({ logGoogleActivity: vi.fn() }));
vi.mock('../client.js', () => ({ googleRead: vi.fn(), googleWrite: vi.fn(), googleSilentFetch: vi.fn() }));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: vi.fn(() => ({ account: { id: 'agent', kind: 'agent', email: 'agent@example.com', enabled: true, connected: true } })),
}));

import { googleRead, googleSilentFetch, googleWrite } from '../client.js';
import { executeGoogleWriteTool } from '../tools-write.js';
import { changesSomething } from '../../agent/tools/registry.js';
import { recordCallsTouched, ledgerTotals } from '../../work/ledger-store.js';
import { createWorkTable, seedTrackerTask } from '../../work/__tests__/work-fixture.js';

const ARCHIVE = { query: 'category:promotions older_than:1y', remove_labels: ['INBOX'] };
const run = (args: Record<string, unknown>) => executeGoogleWriteTool('gmail_label', args, 'agent-1', 'A Worker');
const answer = (data: unknown) => ({ ok: true, data, apiEndpoint: 'x' });
const urls = () => vi.mocked(googleWrite).mock.calls.map((c) => String(c[1]).split('/me/')[1]);
/** Two messages to a conversation, 500 to a page. */
const mailbox = (n: number) => {
  const all = Array.from({ length: n }, (_, i) => ({ id: `m${i}`, threadId: `t${Math.floor(i / 2)}` }));
  vi.mocked(googleSilentFetch).mockImplementation(async (_method, url) => {
    const from = Number(new URL(url).searchParams.get('pageToken') ?? 0);
    return answer({ messages: all.slice(from, from + 500), ...(from + 500 < n ? { nextPageToken: String(from + 500) } : {}) });
  });
};

beforeEach(() => {
  vi.mocked(googleRead).mockReset();
  vi.mocked(googleSilentFetch).mockClear();
  vi.mocked(googleWrite).mockReset().mockResolvedValue(answer({}));
  mailbox(1250);
});

describe('gmail_label with a whole search', () => {
  it('the first call tells the number and changes nothing', async () => {
    const out = await run(ARCHIVE);
    expect(out).toContain('matches 1250 messages in 625 conversations. Nothing was changed.');
    expect(out).toContain('count=1250');
    expect(googleWrite).not.toHaveBeenCalled();
    expect(changesSomething('gmail_label', ARCHIVE)).toBe(false);
    expect(changesSomething('gmail_label', { ...ARCHIVE, count: 1250 })).toBe(true);
  });

  it('with the number, every conversation of every page is archived once, with no look-up, and the ledger counts them', async () => {
    const args = { ...ARCHIVE, count: 1250 };
    const out = await run(args);
    expect(urls()).toEqual(Array.from({ length: 625 }, (_, i) => `threads/t${i}/modify`));
    expect(googleRead).not.toHaveBeenCalled();
    mockDb.current = new Database(':memory:');
    createWorkTable(mockDb.current);
    seedTrackerTask(mockDb.current, { id: 'task-1', agentId: 'agent-1', status: 'in_progress' });
    recordCallsTouched('task-1', [{ id: 'c1', name: 'gmail_label', arguments: args }], [{ toolCallId: 'c1', isError: false, content: out }], () => undefined, 'agent-1');
    expect(ledgerTotals('task-1').touched).toBe(625);
  });

  it('when some writes fail it asks for the same call, not for the ids, and the ledger counts only what changed', async () => {
    const failAfter = (n: number) => {
      vi.mocked(googleWrite).mockReset().mockResolvedValue({ ok: false, data: null, error: '503 backend', apiEndpoint: 'x' });
      for (let i = 0; i < n; i++) vi.mocked(googleWrite).mockResolvedValueOnce(answer({}));
    };
    const args = { ...ARCHIVE, count: 1250 };
    failAfter(300);
    const out = await run(args);
    expect(out).toMatch(/^Error[^]*NOT changed on 325 conversations [^]*make the same call again: what is done already stays as it is\.$/);
    expect(out).not.toContain('retry');
    mockDb.current = new Database(':memory:');
    createWorkTable(mockDb.current);
    seedTrackerTask(mockDb.current, { id: 'task-1', agentId: 'agent-1', status: 'in_progress' });
    recordCallsTouched('task-1', [{ id: 'c1', name: 'gmail_label', arguments: args }], [{ toolCallId: 'c1', isError: true, content: out }], () => undefined, 'agent-1');
    expect(ledgerTotals('task-1').touched).toBe(300);

    failAfter(300);
    expect(await run({ ...args, add_labels: ['STARRED'] })).toMatch(/make the same call again: what is done already stays as it is\.$/);
  });

  it('another label goes to the messages found, in batches', async () => {
    await run({ query: 'from:shop@example.com', add_labels: ['STARRED'], count: 1250 });
    expect(urls()).toEqual(['messages/batchModify', 'messages/batchModify']);
  });

  it('a search that matches another number by now changes nothing and tells the new number', async () => {
    mailbox(3);
    const out = await run({ ...ARCHIVE, count: 1250 });
    expect(out).toMatch(/^Error: .*matches 3 messages in 2 conversations now, not 1250\. Nothing was changed\./);
    expect(googleWrite).not.toHaveBeenCalled();
  });

  it('a page that cannot be read is an error, never a smaller number', async () => {
    vi.mocked(googleSilentFetch)
      .mockResolvedValueOnce(answer({ messages: [{ id: 'm0', threadId: 't0' }], nextPageToken: '500' }))
      .mockResolvedValueOnce({ ok: false, data: null, error: '503 backend', apiEndpoint: 'x' });
    const out = await run({ ...ARCHIVE, count: 1 });
    expect(out).toBe('Error: could not read the whole search (503 backend), so nothing was changed.');
    expect(googleWrite).not.toHaveBeenCalled();
  });

  it('a search that matches nothing is told plainly', async () => {
    mailbox(0);
    expect(await run(ARCHIVE)).toBe(`The search "${ARCHIVE.query}" matches no message. Nothing was changed.`);
  });

  it('a search beside ids is refused: which of the two was meant is not guessed', async () => {
    expect(await run({ ...ARCHIVE, thread_id: 't1' })).toMatch(/^Error: pass query/);
    expect(googleSilentFetch).not.toHaveBeenCalled();
  });
});
