// Teams and Outlook take plain text: what the agent wrote goes out without its markdown.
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
vi.mock('../accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForTool: vi.fn(() => ({ account: { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true, sendEmail: true } })),
}));
import { runMigrations } from '../../db/migrations.js';
import { msGraphRead, msGraphWrite } from '../client.js';
import { executeMicrosoftWriteTool } from '../tools-write.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:'); runMigrations();
  vi.mocked(msGraphRead).mockReset().mockResolvedValue({ ok: true, data: { value: [] } } as never);
  vi.mocked(msGraphWrite).mockReset().mockResolvedValue({ ok: true, data: { id: 'm1' }, error: undefined, apiEndpoint: 'x' } as never);
});

const posted = (): unknown => vi.mocked(msGraphWrite).mock.calls[0]![2];

describe('words the agent writes', () => {
  it('a Teams chat message and channel message go out plain', async () => {
    await executeMicrosoftWriteTool('teams_send_message', { chat_id: 'c1', message: 'See you **Friday**' }, 'a1', 'A Worker');
    expect(posted()).toEqual({ body: { content: 'See you Friday' } });
    vi.mocked(msGraphWrite).mockClear();
    await executeMicrosoftWriteTool('teams_send_channel_message', { team_id: 't', channel_id: 'c', message: '## Plan' }, 'a1', 'A Worker');
    expect(posted()).toEqual({ body: { content: 'Plan' } });
  });

  it('an Outlook mail goes out plain', async () => {
    await executeMicrosoftWriteTool('outlook_send', { to: 'a@example.com', subject: 's', body: 'See you **Friday**' }, 'a1', 'A Worker');
    expect((posted() as { message: { body: { content: string } } }).message.body.content).toBe('See you Friday');
  });
});
