// ── Settings → The Profile tab: "Your mailboxes".
//
// The list is READ-ONLY (owner ruling 2026-10-27): it fills itself from the
// `mailboxes` the identity read now carries, and an owner with nothing connected
// — or an older server that never sends the key at all — sees the none-yet line.
// No box to type in, no Save button: case 4 below holds that absence.
//
// The door mock is the smoke floor's permissive factory, copied from
// `a-failed-load-says-so.test.tsx`. This tab uses no websocket, no toast and no
// router, so it needs none of that file's providers — `render(<ProfileTab />)`
// is the whole shell.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';

// The permissive factory the smoke floor uses — every exported FUNCTION answers
// `{ ok: true, data: [] }`, every exported constant stays real.
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { ProfileTab } from '../components/settings/ProfileTab';

const mocked = () => vi.mocked(api);

const TWO_MAILBOXES = [
  { address: 'me@gmail.test', provider: 'google', accountId: 'g1' },
  { address: 'me@work.test', provider: 'microsoft', accountId: 'm1' },
];

/** What `getIdentity('USER.md')` answers for this case. */
const identityAnswers = (data: unknown) =>
  mocked().getIdentity.mockResolvedValue({ ok: true, data } as never);

beforeEach(() => {
  mocked().getSetting.mockResolvedValue({ ok: true, data: { value: 'Nephew' } } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('The Profile tab lists your mailboxes', () => {
  it('⚠ shows each connected address with its provider', async () => {
    identityAnswers({ content: '# User Profile', mailboxes: TWO_MAILBOXES });
    render(<ProfileTab />);

    expect(await screen.findByText('me@gmail.test')).toBeTruthy();
    expect(screen.getByText('Your mailboxes')).toBeTruthy();
    expect(screen.getByText('me@work.test')).toBeTruthy();
    expect(screen.getByText('Google')).toBeTruthy();
    expect(screen.getByText('Microsoft')).toBeTruthy();
  });

  it('⚠ nothing connected yet says so plainly', async () => {
    identityAnswers({ content: '# User Profile', mailboxes: [] });
    render(<ProfileTab />);

    expect(await screen.findByText(/None yet\. Connect your own Google or Microsoft account/))
      .toBeTruthy();
  });

  it('⚠ an older server that sends no mailboxes key still shows the none-yet line', async () => {
    identityAnswers({ content: '# User Profile' });
    render(<ProfileTab />);

    expect(await screen.findByText(/None yet\. Connect your own Google or Microsoft account/))
      .toBeTruthy();
  });

  it('⚠ the tile is read-only: no textbox inside it', async () => {
    identityAnswers({ content: '# User Profile', mailboxes: TWO_MAILBOXES });
    render(<ProfileTab />);

    await screen.findByText('Your mailboxes');
    const tile = screen.getByText('Your mailboxes').closest('.card') as HTMLElement;
    expect(within(tile).queryAllByRole('textbox')).toHaveLength(0);
  });
});
