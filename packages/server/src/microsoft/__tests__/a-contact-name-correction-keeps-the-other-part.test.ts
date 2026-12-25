// Correcting one part of a contact's name keeps the other part, and one address keeps the other addresses.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../client.js', () => ({
  msGraphRead: vi.fn(async () => ({ ok: true, data: { id: 'me-1' }, error: null })),
  msGraphWrite: vi.fn(async () => ({ ok: true, data: { id: 'x1' }, error: null })),
  calendarPrefix: (id?: string) => (id ? `me/calendars/${id}/` : 'me/'),
  drivePrefix: () => 'me/drive/',
  graphFetch: vi.fn(),
}));
vi.mock('../accounts.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMicrosoftAccountForTool: vi.fn(() => ({
    account: { id: 'agent', kind: 'agent', email: 'agent@example.com', connected: true, sendEmail: true },
  })),
}));

import { msGraphRead, msGraphWrite } from '../client.js';
import { executeMicrosoftWriteTool } from '../tools-write.js';

const update = (args: Record<string, unknown>) => executeMicrosoftWriteTool('contacts_update', { contact_id: 'c1', ...args }, 'agent-1', 'Agent One');
beforeEach(() => {
  vi.mocked(msGraphRead).mockClear().mockResolvedValue({ ok: true, data: { givenName: 'Alex', surname: 'Example' } } as never);
  vi.mocked(msGraphWrite).mockClear();
});

describe('contacts_update', () => {
  it.each([
    [{ first_name: 'Sam' }, 'Sam Example'],
    [{ last_name: 'Sample' }, 'Alex Sample'],
  ])('%j becomes %s', async (args, shown) => {
    await update(args);
    expect(vi.mocked(msGraphWrite).mock.calls[0][2]).toMatchObject({ displayName: shown });
  });

  it('a given display name is used as it is, with nothing read', async () => {
    await update({ name: 'Dr Example', first_name: 'Sam' });
    expect(vi.mocked(msGraphWrite).mock.calls[0][2]).toMatchObject({ displayName: 'Dr Example' });
    expect(msGraphRead).not.toHaveBeenCalled();
  });

  it.each([
    ['new@example.com', ['new@example.com', 'two@example.com']],
    ['two@example.com', ['two@example.com', 'one@example.com']],
    ['', ['two@example.com']],
  ])('the single address "%s" gives %j', async (email, all) => {
    vi.mocked(msGraphRead).mockResolvedValue({ ok: true, data: { emailAddresses: [{ address: 'one@example.com' }, { address: 'two@example.com' }] } } as never);
    await update({ email });
    expect(vi.mocked(msGraphWrite).mock.calls[0][2]).toEqual({ emailAddresses: all.map((address) => ({ address })) });
  });

  it('a list of addresses replaces them all, with nothing read', async () => {
    await update({ emails: ['only@example.com'] });
    expect(vi.mocked(msGraphWrite).mock.calls[0][2]).toEqual({ emailAddresses: [{ address: 'only@example.com' }] });
    expect(msGraphRead).not.toHaveBeenCalled();
  });

  it('a contact that cannot be read is not renamed', async () => {
    vi.mocked(msGraphRead).mockResolvedValue({ ok: false, error: 'not found' } as never);
    expect(await update({ first_name: 'Sam' })).toBe('Error reading contact: not found');
    expect(msGraphWrite).not.toHaveBeenCalled();
  });
});
