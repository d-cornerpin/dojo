// An accented display name made the whole To/Cc/Bcc line one encoded word, address and commas
// included, so Gmail answered "Invalid To header". Only the display name may be encoded:
// `=?utf-8?B?...?= <addr>`.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(), getDbPath: () => ':memory:',
}));
import { runMigrations } from '../../db/migrations.js';

vi.mock('../../services/email-attachments.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), readLocalAttachments: vi.fn() }));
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

import { googleWrite } from '../client.js';
import { executeGoogleWriteTool } from '../tools-write.js';
import { readLocalAttachments } from '../../services/email-attachments.js';

const ok = (data: unknown) => ({ ok: true, data, error: undefined, apiEndpoint: 'x' });
const send = (args: Record<string, unknown>) => executeGoogleWriteTool('gmail_send', { subject: 'Hi', body: 'Hello', ...args }, 'agent-1', 'A Worker');

const rawHeader = (name: string): string => {
  const body = vi.mocked(googleWrite).mock.calls[0]?.[2] as Record<string, unknown>;
  const raw = (body.raw ?? (body.message as Record<string, unknown> | undefined)?.raw) as string;
  const headBlock = Buffer.from(raw, 'base64url').toString('utf8').split('\r\n\r\n')[0];
  const m = headBlock.match(new RegExp(`^${name}: (.*)$`, 'm'));
  return m ? m[1] : '';
};
const words = (s: string) => [...s.matchAll(/=\?utf-8\?B\?([^?]*)\?=/g)].map((m) => Buffer.from(m[1], 'base64').toString('utf8'));

beforeEach(() => {
  mockDb.current = new Database(':memory:'); runMigrations();
  vi.mocked(googleWrite).mockReset();
  vi.mocked(googleWrite).mockResolvedValue(ok({ id: 'm2', threadId: 't1' }) as never);
});

describe('address headers encode only the display name', () => {
  it('keeps the address outside the encoded word', async () => {
    await send({ to: 'Señor Dueño <dueno@example.com>' });
    const to = rawHeader('To');
    expect(to.replace(/=\?utf-8\?B\?[^?]*\?=/g, '')).toContain('<dueno@example.com>');
    expect(words(to)).toEqual(['Señor Dueño']);
  });

  it('leaves ASCII entries alone and encodes just the accented quoted name', async () => {
    await send({ to: 'Auntie Florist <auntie@example.com>, "Señora Q" <senora@example.com>' });
    const to = rawHeader('To');
    expect(to.startsWith('Auntie Florist <auntie@example.com>, =?utf-8?B?')).toBe(true);
    expect(to.endsWith('?= <senora@example.com>')).toBe(true);
    expect(words(to)).toEqual(['Señora Q']);
  });

  it('does not touch an all-ASCII To line', async () => {
    await send({ to: 'Auntie Florist <auntie@example.com>,cousin@example.com' });
    expect(rawHeader('To')).toBe('Auntie Florist <auntie@example.com>,cousin@example.com');
  });

  it('still encodes a non-ASCII Subject as one word', async () => {
    await send({ to: 'auntie@example.com', subject: 'Café' });
    const subject = rawHeader('Subject');
    expect(subject).toMatch(/^=\?utf-8\?B\?[^?]*\?=$/);
    expect(words(subject)).toEqual(['Café']);
  });
});

describe('an attachment name in the headers', () => {
  const attach = async (name: string): Promise<string> => {
    vi.mocked(readLocalAttachments).mockReturnValue({ ok: true, attachments: [{ name, mimeType: 'text/plain', size: 1, content: Buffer.from('x'), path: name }] });
    await send({ to: 'auntie@example.com', attachments: [name] });
    const { raw } = vi.mocked(googleWrite).mock.calls.at(-1)![2] as { raw: string };
    return Buffer.from(raw, 'base64url').toString('utf8');
  };

  it('outside ASCII is written in the forms mail programs read', async () => {
    const mail = await attach("Men\u00fc (1).txt");
    expect(words(/; name="([^"]*)"/.exec(mail)![1])).toEqual(["Men\u00fc (1).txt"]);
    expect(mail).toContain("Content-Disposition: attachment; filename*=UTF-8''Men%C3%BC%20%281%29.txt\r\n");
  });

  it('in plain ASCII stays as it is', async () => {
    const mail = await attach('menu (1).txt');
    expect(mail).toContain('name="menu (1).txt"\r\n');
    expect(mail).toContain('filename="menu (1).txt"\r\n');
  });
});
