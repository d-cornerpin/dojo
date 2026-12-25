// The first account's row stays, blank, after Disconnect. The card does not list it: it offers sign-in again,
// and on a full card "Add account" signs in to that row.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const calls: string[] = [];
const blank = { id: 'agent', kind: 'agent', position: 1, email: null as string | null, enabled: false, connected: false, services: {}, watchEmail: true, sendEmail: true, lastVerified: null };
let accounts: (typeof blank)[] = [];

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    request: vi.fn(async (path: string) => {
      calls.push(path);
      const status = { slots: { agent: {}, user: {} }, accounts, maxPerKind: 2, lastActivity: null, todayActivity: { reads: 0, writes: 0 }, officeTools: { status: 'installed', error: null } };
      return path.endsWith('/status') ? { ok: true, data: status } : { ok: false, error: 'sign-in refused' };
    }),
  });
});

import { GoogleWorkspaceSettings } from '../components/GoogleWorkspaceSettings';
import { MicrosoftWorkspaceSettings } from '../components/MicrosoftWorkspaceSettings';

beforeEach(() => { calls.length = 0; window.localStorage.clear(); });

describe.each([['google', GoogleWorkspaceSettings], ['microsoft', MicrosoftWorkspaceSettings]] as const)('the %s card after a disconnect', (provider, Card) => {
  it('goes back to Sign in when it was the only account', async () => {
    accounts = [blank];
    render(<Card />);
    expect(await screen.findByRole('button', { name: /^Sign in, Agent's/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Reconnect/ })).toBeNull();
    expect(screen.queryByText('disconnected')).toBeNull();
  });

  it('adds into the blank row when the other rows fill the card', async () => {
    accounts = [blank, { ...blank, id: 'second', position: 2, email: 'second@example.test', connected: true, enabled: true }];
    render(<Card />);
    fireEvent.click(await screen.findByRole('button', { name: /^Agent's/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Add account, Agent's/ }));
    await waitFor(() => expect(calls).toContain(`/${provider}/connect?slot=agent`));
  });
});
