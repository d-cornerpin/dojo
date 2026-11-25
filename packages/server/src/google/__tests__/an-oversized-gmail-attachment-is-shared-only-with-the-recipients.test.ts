// A file too large for Gmail goes to Drive and is shared with the mail's own recipients by address, never as a
// link anyone can open. Driven through executeTool, with Google's API faked at fetch.
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../auth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getValidAccessTokenForAccount: async () => 'token' }));
vi.mock('../accounts.js', async (orig) => {
  const account = { id: 'agent', kind: 'agent', position: 1, email: 'agent@example.com', enabled: true, connected: true, sendEmail: true, enabledServices: null };
  return { ...(await orig<Record<string, unknown>>()), resolveGoogleAccountForTool: () => ({ account }), getGoogleAccount: () => account, listGoogleAccounts: () => [account] };
});

import { runMigrations } from '../../db/migrations.js';
import { homeDir } from '../../home.js';
import { executeTool } from '../../agent/tools/index.js';
import { freshReplyDb, AGENT } from '../../agent/v2/__tests__/helpers/reply-sender.js';

const BIG = path.join(homeDir(), 'floor-plan.pdf');
const ORIGINAL_FETCH = globalThis.fetch;
afterAll(() => { globalThis.fetch = ORIGINAL_FETCH; fs.rmSync(BIG, { force: true }); });
const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const permissions: unknown[] = [];

beforeEach(() => {
  freshReplyDb(runMigrations);
  permissions.length = 0;
  fs.writeFileSync(BIG, '');
  fs.truncateSync(BIG, 26 * 1024 * 1024);
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/permissions')) { permissions.push(JSON.parse(String(init?.body))); return json({ id: 'perm-1' }); }
    if (u.includes('/messages/send')) return json({ id: 'msg-1', threadId: 't-1' });
    if (u.includes('/upload/')) return json({ id: 'file-1', name: 'floor-plan.pdf', webViewLink: 'https://drive.example.com/file-1' });
    if (u.includes('/files?q=')) return json({ files: [{ id: 'folder-1' }] });
    return json({});
  }) as typeof fetch;
});

describe('an oversized gmail attachment is shared only with the recipients', () => {
  it('each recipient is given read access by address and no anyone-with-the-link permission is made', async () => {
    const out = JSON.stringify(await executeTool(AGENT, { id: 'call-1', name: 'gmail_send', arguments: { to: 'Ann Lee <ann@example.com>', cc: 'bob@example.com', bcc: 'cy@example.com', subject: 'Plan', body: 'Attached.', attachments: [BIG] } }));
    expect(out).toContain('Email sent');
    expect(permissions).toEqual([
      { role: 'reader', type: 'user', emailAddress: 'ann@example.com' },
      { role: 'reader', type: 'user', emailAddress: 'bob@example.com' },
      { role: 'reader', type: 'user', emailAddress: 'cy@example.com' },
    ]);
  });
});
