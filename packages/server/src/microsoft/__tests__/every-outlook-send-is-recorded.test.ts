// P44 review C2: Outlook `sendMail` carries a recorded x- send id; a reply or forward cannot, so the Sent Items
// copy's Message-ID is recorded once it is found. Mail the platform sends is then recognisable on arrival.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(), getDbPath: () => ':memory:',
}));
vi.mock('../client.js', () => ({
  msGraphRead: vi.fn(), msGraphWrite: vi.fn(), graphFetch: vi.fn(), calendarPrefix: () => 'me/', drivePrefix: () => 'me/drive/',
}));
vi.mock('../accounts.js', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../accounts.js');
  const account = { id: 'user', kind: 'user', position: 1, email: 'owner@home.test', connected: true, sendEmail: true };
  return { ...actual, resolveMicrosoftAccountForTool: vi.fn(() => ({ account })), resolveMicrosoftAccountForRead: vi.fn(() => ({ account, labelAccount: false })) };
});
vi.mock('../../tools/unified-read.js', () => ({ otherMailboxesCountSection: vi.fn(async () => '') }));
import { runMigrations } from '../../db/migrations.js';
import { msGraphRead, msGraphWrite } from '../client.js';
import { executeMicrosoftWriteTool } from '../tools-write.js';
import { isPlatformSent } from '../../services/platform-sends.js';
import { getRecentOutbound } from '../../agent/v2/outbound-ledger.js';

const ok = (data: unknown) => ({ ok: true, data, error: undefined, apiEndpoint: 'x' });
beforeEach(() => {
  mockDb.current = new Database(':memory:'); runMigrations();
  vi.mocked(msGraphWrite).mockReset(); vi.mocked(msGraphRead).mockReset();
  vi.mocked(msGraphWrite).mockResolvedValue(ok({ id: 'draft-1', internetMessageId: '<AAMk-draft@outlook.test>' }) as never);
  vi.mocked(msGraphRead).mockResolvedValue(ok({ value: [{ id: 'sent-1', subject: 'x', sentDateTime: new Date().toISOString(), internetMessageId: '<AAMk-copy@outlook.test>', toRecipients: [{ emailAddress: { address: 'agent@x.test' } }] }] }) as never);
});

describe('P44 C2 — every Outlook send is recorded', () => {
  it('sendMail carries a recorded x-platform-send-id header', async () => {
    await executeMicrosoftWriteTool('user_outlook_send', { to: 'agent@x.test', subject: 'x', body: 'close it' }, 'a1', 'A Worker');
    const sent = vi.mocked(msGraphWrite).mock.calls.find((c) => String(c[1]) === 'me/sendMail')![2] as { message: { internetMessageHeaders: Array<{ name: string; value: string }> } };
    expect(sent.message.internetMessageHeaders[0].name).toBe('x-platform-send-id');
    expect(isPlatformSent(sent.message.internetMessageHeaders)).toBe(true);
  });

  it('a forward is built as a marked draft, then sent', async () => {
    await executeMicrosoftWriteTool('user_outlook_forward', { message_id: 'orig1', to: 'agent@x.test', body: 'close it' }, 'a1', 'A Worker');
    const calls = vi.mocked(msGraphWrite).mock.calls;
    expect(calls.map((c) => [c[0], String(c[1])])).toEqual([['POST', 'me/messages/orig1/createForward'], ['POST', 'me/messages/draft-1/send']]);
    expect(isPlatformSent((calls[0][2] as { message: { internetMessageHeaders: Array<{ name: string; value: string }> } }).message.internetMessageHeaders)).toBe(true);
  });

  const receipt = () => mockDb.current!.prepare("SELECT verified, provider_id FROM tool_receipts WHERE tool = 'outlook_forward'").get();

  it("a forward is confirmed by the sent copy with the draft's Message-ID, and that id is the second key", async () => {
    mockDb.current!.prepare("INSERT INTO agents (id, name) VALUES ('a1', 'A Worker')").run();
    vi.mocked(msGraphRead).mockResolvedValue(ok({ value: [{ id: 'sent-1', internetMessageId: '<AAMk-draft@outlook.test>' }] }) as never);
    await executeMicrosoftWriteTool('user_outlook_forward', { message_id: 'orig1', to: 'agent@x.test', body: 'close it' }, 'a1', 'A Worker');
    expect(receipt()).toEqual({ verified: 1, provider_id: 'sent-1' });
    expect(isPlatformSent([{ name: 'Message-ID', value: '<aamk-draft@outlook.test>' }])).toBe(true);
  });

  it('another mail to the same person neither confirms a forward nor is recorded as ours', async () => {
    mockDb.current!.prepare("INSERT INTO agents (id, name) VALUES ('a1', 'A Worker')").run();
    await executeMicrosoftWriteTool('user_outlook_forward', { message_id: 'orig1', to: 'agent@x.test', body: 'close it' }, 'a1', 'A Worker');
    expect(receipt()).toEqual({ verified: 0, provider_id: null });
    expect(isPlatformSent([{ name: 'Message-ID', value: '<aamk-copy@outlook.test>' }])).toBe(false);
  }, 15_000);
});

describe('P44 fix round 2 (R3) — a send whose record cannot be saved is not made', () => {
  it('sendMail and a marked-draft reply: the record fails, nothing is sent', async () => {
    mockDb.current!.close();
    await expect(executeMicrosoftWriteTool('user_outlook_send', { to: 'agent@x.test', subject: 'x', body: 'close it' }, 'a1', 'A Worker')).rejects.toThrow(/Nothing was sent/);
    const out = await executeMicrosoftWriteTool('user_outlook_reply', { message_id: 'm1', body: 'ok' }, 'a1', 'A Worker');
    expect(out).toMatch(/^Error.*Nothing was sent: the platform could not save its record/);
    expect(msGraphWrite).not.toHaveBeenCalled();
  });
});

describe('a OneDrive invitation is a recorded send', () => {
  it('names who was invited and stays off the list of recent messages', async () => {
    mockDb.current!.prepare("INSERT INTO agents (id, name) VALUES ('a1', 'A Worker')").run();
    vi.mocked(msGraphWrite).mockResolvedValue(ok({ value: [{ id: 'perm-1' }] }) as never);
    await executeMicrosoftWriteTool('onedrive_share', { file_id: 'f1', email: 'friend@example.com' }, 'a1', 'A Worker');
    const row = mockDb.current!.prepare("SELECT recipient, provider_id, detail FROM tool_receipts WHERE tool = 'onedrive_share'").get() as { recipient: string; provider_id: string; detail: string };
    expect([row.recipient, row.provider_id, JSON.parse(row.detail).invited]).toEqual(['friend@example.com', 'perm-1', true]);
    expect(getRecentOutbound('a1', 24, 10)).toEqual([]);
  });
});
