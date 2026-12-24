// ════════════════════════════════════════════════════════════════════════════════════════
// THE REPLY-ALL RECIPIENT PAIR: ORIGINAL FROM ON THE TO LINE, ORIGINAL TO + CC ON THE CC LINE.
//
// THE DEFECT. `gmailReplyContext` built a reply-all recipient list as
// `[from, to].filter(Boolean).join(', ')` — it (a) dropped everyone on the original
// Cc line, and (b) kept the replying mailbox's own address when it sat on the To line,
// so the agent emailed itself. The reply must address every original recipient minus
// the mailbox sending it — the original From on To, the original To + Cc on Cc — with
// duplicates collapsed case-insensitively by bare address while the original display
// form is kept. A plain reply has no Cc line at all.
// ════════════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, vi, beforeEach } from 'vitest';
import Database from 'better-sqlite3';

// Every send now records its send id before it goes out (P44), so the send needs a database to write to.
const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(), getDbPath: () => ':memory:',
}));
import { runMigrations } from '../../db/migrations.js';

vi.mock('../client.js', () => ({ googleRead: vi.fn(), googleWrite: vi.fn() }));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: vi.fn(() => ({
    account: {
      id: 'agent', kind: 'agent', position: 1, email: 'agent@example.com',
      enabled: true, connected: true, accessToken: null, refreshToken: null,
      tokenExpiresAt: null, grantedScopes: null, enabledServices: null,
      watchEmail: false, sendEmail: true, lastVerifiedAt: null,
    },
  })),
}));

import { googleRead, googleWrite } from '../client.js';
import { executeGoogleWriteTool } from '../tools-write.js';

const ok = (data: unknown) => ({ ok: true, data, error: undefined, apiEndpoint: 'x' });
const run = (args: Record<string, unknown>) => executeGoogleWriteTool('gmail_reply', args, 'agent-1', 'A Worker');
const runDraft = (args: Record<string, unknown>) => executeGoogleWriteTool('gmail_draft', args, 'agent-1', 'A Worker');

const originalMessage = (headers: Array<{ name: string; value: string }>) => ({
  threadId: 'thr9',
  payload: { headers },
});

const writtenBody = () => vi.mocked(googleWrite).mock.calls[0]?.[2] as Record<string, unknown>;
const rawOf = (): string => {
  const body = writtenBody();
  const raw = body.raw ?? (body.message as Record<string, unknown> | undefined)?.raw;
  return raw as string;
};
const rawHeader = (name: string): string => {
  const headBlock = Buffer.from(rawOf(), 'base64url').toString('utf8').split('\r\n\r\n')[0];
  const m = headBlock.match(new RegExp(`^${name}: (.*)$`, 'm'));
  return m ? m[1] : '';
};
const rawTo = () => rawHeader('To');
const rawCc = () => rawHeader('Cc');

beforeEach(() => {
  mockDb.current = new Database(':memory:'); runMigrations();
  vi.mocked(googleRead).mockReset();
  vi.mocked(googleWrite).mockReset();
  vi.mocked(googleWrite).mockResolvedValue(ok({ id: 'm2', threadId: 'thr9' }) as never);
});

describe('gmail_reply reply-all recipients', () => {
  it('puts the original From on To and the original To + Cc on Cc, minus the own mailbox', async () => {
    vi.mocked(googleRead).mockResolvedValue(ok(originalMessage([
      { name: 'From', value: 'a@example.net' },
      { name: 'To', value: 'agent@example.com, b@example.net' },
      { name: 'Cc', value: 'c@example.net' },
      { name: 'Subject', value: 'Hello' },
      { name: 'Message-ID', value: '<msg1@example.net>' },
    ])) as never);

    const out = await run({ message_id: 'm1', reply_all: true });
    expect(out).toMatch(/^Reply sent/);
    expect(rawTo()).toBe('a@example.net');
    expect(rawCc()).toBe('b@example.net, c@example.net');
  });

  it('drops Cc addresses already on To by bare address, case-insensitively, keeping the first form', async () => {
    vi.mocked(googleRead).mockResolvedValue(ok(originalMessage([
      { name: 'From', value: 'a@example.net' },
      { name: 'To', value: 'b@example.net' },
      { name: 'Cc', value: 'a@example.net, B@Example.net' },
      { name: 'Subject', value: 'Hello' },
      { name: 'Message-ID', value: '<msg1@example.net>' },
    ])) as never);

    const out = await run({ message_id: 'm1', reply_all: true });
    expect(out).toMatch(/^Reply sent/);
    expect(rawTo()).toBe('a@example.net');
    expect(rawCc()).toBe('b@example.net');
  });

  it('drops the own mailbox when it sits on the Cc line', async () => {
    vi.mocked(googleRead).mockResolvedValue(ok(originalMessage([
      { name: 'From', value: 'a@example.net' },
      { name: 'To', value: 'b@example.net' },
      { name: 'Cc', value: 'AGENT@example.com' },
      { name: 'Subject', value: 'Hello' },
      { name: 'Message-ID', value: '<msg1@example.net>' },
    ])) as never);

    const out = await run({ message_id: 'm1', reply_all: true });
    expect(out).toMatch(/^Reply sent/);
    expect(rawTo()).toBe('a@example.net');
    expect(rawCc()).toBe('b@example.net');
  });

  it('replying to its own sent message puts To minus itself on To and Cc minus itself on Cc', async () => {
    vi.mocked(googleRead).mockResolvedValue(ok(originalMessage([
      { name: 'From', value: 'Me <agent@example.com>' },
      { name: 'To', value: 'b@example.net, agent@example.com' },
      { name: 'Cc', value: 'c@example.net' },
      { name: 'Subject', value: 'Hello' },
      { name: 'Message-ID', value: '<msg1@example.net>' },
    ])) as never);

    const out = await run({ message_id: 'm1', reply_all: true });
    expect(out).toMatch(/^Reply sent/);
    expect(rawTo()).toBe('b@example.net');
    expect(rawCc()).toBe('c@example.net');
  });

  it('keeps the original display names', async () => {
    vi.mocked(googleRead).mockResolvedValue(ok(originalMessage([
      { name: 'From', value: 'Auntie <a@example.net>' },
      { name: 'To', value: 'Cousin <b@example.net>' },
      { name: 'Subject', value: 'Hello' },
      { name: 'Message-ID', value: '<msg1@example.net>' },
    ])) as never);

    const out = await run({ message_id: 'm1', reply_all: true });
    expect(out).toMatch(/^Reply sent/);
    expect(rawTo()).toBe('Auntie <a@example.net>');
    expect(rawCc()).toBe('Cousin <b@example.net>');
  });

  it('a plain reply stays just the original From with no Cc line', async () => {
    vi.mocked(googleRead).mockResolvedValue(ok(originalMessage([
      { name: 'From', value: 'a@example.net' },
      { name: 'To', value: 'agent@example.com, b@example.net' },
      { name: 'Cc', value: 'c@example.net' },
      { name: 'Subject', value: 'Hello' },
      { name: 'Message-ID', value: '<msg1@example.net>' },
    ])) as never);

    const out = await run({ message_id: 'm1' });
    expect(out).toMatch(/^Reply sent/);
    expect(rawTo()).toBe('a@example.net');
    expect(rawCc()).toBe('');
  });

  it('a plain reply to its own sent message goes to the person written to, with no Cc', async () => {
    vi.mocked(googleRead).mockResolvedValue(ok(originalMessage([
      { name: 'From', value: 'Me <agent@example.com>' },
      { name: 'To', value: 'b@example.net, agent@example.com' },
      { name: 'Cc', value: 'c@example.net' },
      { name: 'Subject', value: 'Hello' },
    ])) as never);

    const out = await run({ message_id: 'm1' });
    expect(out).toMatch(/^Reply sent/);
    expect(rawTo()).toBe('b@example.net');
    expect(rawCc()).toBe('');
  });

  it('a plain reply to a note to itself still goes to itself', async () => {
    vi.mocked(googleRead).mockResolvedValue(ok(originalMessage([
      { name: 'From', value: 'agent@example.com' },
      { name: 'To', value: 'agent@example.com' },
      { name: 'Subject', value: 'Note' },
    ])) as never);

    const out = await run({ message_id: 'm1' });
    expect(out).toMatch(/^Reply sent/);
    expect(rawTo()).toBe('agent@example.com');
  });

  it('end to end: the raw gmail_reply message carries the To and Cc lines', async () => {
    vi.mocked(googleRead).mockResolvedValue(ok(originalMessage([
      { name: 'From', value: 'a@example.net' },
      { name: 'To', value: 'agent@example.com, b@example.net' },
      { name: 'Cc', value: 'c@example.net' },
      { name: 'Subject', value: 'Hello' },
      { name: 'Message-ID', value: '<msg1@example.net>' },
    ])) as never);

    const out = await run({ message_id: 'm1', reply_all: true });
    expect(out).toMatch(/^Reply sent/);
    // The Cc header must be requested from Gmail's metadata, or it is never present.
    expect(String(vi.mocked(googleRead).mock.calls[0]?.[0])).toContain('metadataHeaders=Cc');
    const headBlock = Buffer.from(writtenBody().raw as string, 'base64url').toString('utf8').split('\r\n\r\n')[0];
    expect(headBlock).toMatch(/^To: a@example\.net$/m);
    expect(headBlock).toMatch(/^Cc: b@example\.net, c@example\.net$/m);
  });

  it('a reply-all draft uses the context Cc when no cc arg is passed', async () => {
    vi.mocked(googleRead).mockResolvedValue(ok(originalMessage([
      { name: 'From', value: 'a@example.net' },
      { name: 'To', value: 'agent@example.com, b@example.net' },
      { name: 'Cc', value: 'c@example.net' },
      { name: 'Subject', value: 'Hello' },
      { name: 'Message-ID', value: '<msg1@example.net>' },
    ])) as never);

    const out = await runDraft({ reply_to_message_id: 'm1', reply_all: true, body: 'hi' });
    expect(out).toMatch(/^Draft saved/);
    expect(rawTo()).toBe('a@example.net');
    expect(rawCc()).toBe('b@example.net, c@example.net');
  });

  it('a reply-all draft honors an explicit agent cc over the context Cc', async () => {
    vi.mocked(googleRead).mockResolvedValue(ok(originalMessage([
      { name: 'From', value: 'a@example.net' },
      { name: 'To', value: 'agent@example.com, b@example.net' },
      { name: 'Cc', value: 'c@example.net' },
      { name: 'Subject', value: 'Hello' },
      { name: 'Message-ID', value: '<msg1@example.net>' },
    ])) as never);

    const out = await runDraft({ reply_to_message_id: 'm1', reply_all: true, cc: 'z@example.net', body: 'hi' });
    expect(out).toMatch(/^Draft saved/);
    expect(rawTo()).toBe('a@example.net');
    expect(rawCc()).toBe('z@example.net');
  });
});
