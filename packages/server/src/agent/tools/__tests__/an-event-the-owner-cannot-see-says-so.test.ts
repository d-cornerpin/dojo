// "Put the dentist on my calendar" must not end on the agent's own calendar with a plain "created".

import { describe, it, expect, vi, beforeEach } from 'vitest';

const own = { account: { id: 'a1', email: 'agent@example.com', sendEmail: true } };
type Owner = { id: string; email: string; connected: boolean };
const owners = vi.hoisted(() => ({ google: [] as Owner[], microsoft: [] as Owner[] }));
vi.mock('../../../google/client.js', () => ({
  googleRead: vi.fn(),
  googleWrite: vi.fn(async () => ({ ok: true, data: { id: 'ev1' }, error: null })),
}));
vi.mock('../../../google/accounts.js', () => ({
  resolveGoogleAccountForTool: vi.fn(() => own),
  listGoogleAccounts: vi.fn(() => owners.google),
}));
vi.mock('../../../microsoft/client.js', () => ({
  msGraphRead: vi.fn(),
  msGraphWrite: vi.fn(async () => ({ ok: true, data: { id: 'ev1' }, error: null })),
  calendarPrefix: (id?: string) => (id ? `me/calendars/${id}/` : 'me/'),
  drivePrefix: () => 'me/drive/',
  graphFetch: vi.fn(),
}));
vi.mock('../../../microsoft/accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForTool: vi.fn(() => own),
  listMicrosoftAccounts: vi.fn(() => owners.microsoft),
}));
vi.mock('../../../receipts/store.js', () => ({ writeToolReceipt: vi.fn() }));
vi.mock('../../../services/platform-sends.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  recordInvitation: vi.fn(),
}));

import { executeGoogleWriteTool } from '../../../google/tools-write.js';
import { executeMicrosoftWriteTool } from '../../../microsoft/tools-write.js';

const dentist = { title: 'Dentist', start: '2030-01-02T15:00:00', end: '2030-01-02T16:00:00' };
const providers = [
  { tool: 'calendar_create', run: executeGoogleWriteTool, twin: 'user_calendar_create', mine: 'google', other: 'microsoft', otherTwin: 'user_calendar_create_ms' },
  { tool: 'calendar_create_ms', run: executeMicrosoftWriteTool, twin: 'user_calendar_create_ms', mine: 'microsoft', other: 'google', otherTwin: 'user_calendar_create' },
] as const;
const at = (provider: string, connected = true): Owner => ({ id: provider, email: `Owner@${provider}.example.com`, connected });
const create = (run: typeof executeGoogleWriteTool, tool: string, args: Record<string, unknown> = dentist) => run(tool, args, 'agent-1', 'Agent One');

beforeEach(() => {
  owners.google = [at('google')];
  owners.microsoft = [at('microsoft')];
});

describe.each(providers)('$tool on the agent\'s own calendar', ({ tool, run, twin, mine, other, otherTwin }) => {
  it('says the owner\'s calendar does not have it, and names the tool of the same provider', async () => {
    const out = await create(run, tool);
    expect(out).toContain('on the agent\'s own calendar');
    expect(out).toContain(`with ${twin}.`);
  });

  it('says nothing of it when the owner is a guest at either address, or the create was on the owner\'s account', async () => {
    for (const provider of [mine, other]) {
      expect(await create(run, tool, { ...dentist, attendees: [`owner@${provider}.example.com`] })).not.toContain('own calendar');
    }
    expect(await create(run, `user_${tool}`)).not.toContain('own calendar');
  });

  it('says nothing of it when the owner\'s account is signed out', async () => {
    owners.google = [at('google', false)];
    owners.microsoft = [at('microsoft', false)];
    expect(await create(run, tool)).not.toContain('own calendar');
  });

  it('names the other provider\'s tool when that is the only one the owner has', async () => {
    owners[mine] = [];
    expect(await create(run, tool)).toContain(`with ${otherTwin}.`);
  });
});

describe('calendar_create with the agent account\'s own address as the calendar', () => {
  it('is the same calendar as the main one', async () => {
    expect(await create(executeGoogleWriteTool, 'calendar_create', { ...dentist, calendar_id: 'Agent@example.com' })).toContain('own calendar');
    expect(await create(executeGoogleWriteTool, 'calendar_create', { ...dentist, calendar_id: 'team@example.com' })).not.toContain('own calendar');
  });
});
