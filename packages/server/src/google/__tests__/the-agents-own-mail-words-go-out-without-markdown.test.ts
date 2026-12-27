// Mail and Teams take plain text: what the agent wrote goes out without its markdown, and a forwarded mail keeps
// the quote marks and lists its own writer put there.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(), getDbPath: () => ':memory:',
}));
vi.mock('../client.js', () => ({ googleRead: vi.fn(), googleWrite: vi.fn() }));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: vi.fn(() => ({ account: { id: 'agent', kind: 'agent', email: 'agent@example.com', enabled: true, connected: true, sendEmail: true } })),
}));
import { runMigrations } from '../../db/migrations.js';
import { googleRead, googleWrite } from '../client.js';
import { executeGoogleWriteTool } from '../tools-write.js';

const ORIGINAL = '> they wrote this\n- **their** point';
const ok = (data: unknown) => ({ ok: true, data, error: undefined, apiEndpoint: 'x' });
beforeEach(() => {
  mockDb.current = new Database(':memory:'); runMigrations();
  vi.mocked(googleWrite).mockReset().mockResolvedValue(ok({ id: 'sent1', threadId: 't1' }) as never);
  vi.mocked(googleRead).mockReset().mockResolvedValue(ok({ threadId: 't1', payload: { mimeType: 'text/plain', body: { data: Buffer.from(ORIGINAL).toString('base64url') }, headers: [{ name: 'From', value: 'x@example.com' }, { name: 'Subject', value: 'hi' }] } }) as never);
});

const sent = (): string => Buffer.from((vi.mocked(googleWrite).mock.calls[0]![2] as { raw: string }).raw, 'base64url').toString('utf8');

describe('mail the agent writes', () => {
  it('goes out without markdown', async () => {
    await executeGoogleWriteTool('gmail_send', { to: 'a@example.com', subject: 's', body: 'See you **Friday**' }, 'a1', 'A Worker');
    expect(sent()).toContain('See you Friday');
    expect(sent()).not.toContain('**');
  });

  it('a forward cleans the note and leaves the forwarded mail as it was', async () => {
    await executeGoogleWriteTool('gmail_forward', { message_id: 'm1', to: 'a@example.com', body: '**For you**' }, 'a1', 'A Worker');
    expect(sent()).toContain('For you');
    expect(sent()).not.toContain('**For you**');
    expect(sent()).toContain('> they wrote this');
    expect(sent()).toContain('- **their** point');
  });
});
