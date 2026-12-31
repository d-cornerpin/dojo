// A line break inside a mail's subject, address or threading field does not become a header of its own. Driven through
// executeTool, with Google's API faked at fetch.
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../auth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getValidAccessTokenForAccount: async () => 'token' }));
vi.mock('../accounts.js', async (orig) => {
  const account = { id: 'agent', kind: 'agent', position: 1, email: 'agent@example.com', enabled: true, connected: true, sendEmail: true, enabledServices: null };
  return { ...(await orig<Record<string, unknown>>()), resolveGoogleAccountForTool: () => ({ account }), getGoogleAccount: () => account, listGoogleAccounts: () => [account] };
});

import { executeTool } from '../../agent/tools/index.js';
import { runMigrations } from '../../db/migrations.js';
import { freshReplyDb, AGENT } from '../../agent/v2/__tests__/helpers/reply-sender.js';

const ORIGINAL_FETCH = globalThis.fetch;
afterAll(() => { globalThis.fetch = ORIGINAL_FETCH; });

const json = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
let sent = '';
const original = [
  { name: 'From', value: 'person@example.com' },
  { name: 'Subject', value: 'Hello\r\nBcc: hidden@example.com' },
  { name: 'Message-ID', value: '<one@example.com>\r\nBcc: hidden@example.com' },
];
const headerLines = (): string[] => sent.split('\r\n\r\n')[0].split(/\r\n|\r|\n/);

beforeEach(() => {
  freshReplyDb(runMigrations);
  sent = '';
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes('/messages/send')) {
      sent = Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, 'base64url').toString();
    }
    if (String(url).includes('format=metadata')) return json({ threadId: 'thread-1', payload: { headers: original } });
    return json({ id: 'sent-1' });
  }) as typeof fetch;
});

describe('a line break in a subject or address', () => {
  it('adds no header to a new mail', async () => {
    await executeTool(AGENT, { id: 'call-mail', name: 'gmail_send', arguments: {
      to: 'person@example.com\r\nBcc: hidden@example.com', cc: 'other@example.com\nBcc: hidden@example.com',
      subject: 'Hello\r\nBcc: hidden@example.com', body: 'Hi.',
    } });
    expect(headerLines()).toContain('Subject: Hello Bcc: hidden@example.com');
    expect(headerLines().filter((line) => line.startsWith('Bcc:'))).toEqual([]);
  });

  it('is gone from a subject that is sent encoded', async () => {
    await executeTool(AGENT, { id: 'call-mail', name: 'gmail_send', arguments: {
      to: 'person@example.com', subject: 'Olá\r\nBcc: hidden@example.com', body: 'Hi.',
    } });
    const encoded = headerLines().find((line) => line.startsWith('Subject:'))?.match(/\?B\?(.*)\?=/)?.[1] ?? '';
    expect(Buffer.from(encoded, 'base64').toString()).toBe('Olá Bcc: hidden@example.com');
  });

  it('adds no header to a reply, whatever the mail it answers holds', async () => {
    await executeTool(AGENT, { id: 'call-mail', name: 'gmail_reply', arguments: { message_id: 'mail-1', body: 'Hi.' } });
    expect(headerLines()).toContain('In-Reply-To: <one@example.com> Bcc: hidden@example.com');
    expect(headerLines()).toContain('Subject: Re: Hello Bcc: hidden@example.com');
    expect(headerLines().filter((line) => line.startsWith('Bcc:'))).toEqual([]);
  });
});
