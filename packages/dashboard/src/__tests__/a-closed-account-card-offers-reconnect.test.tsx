// A closed Google or Microsoft card with a disconnected account offers Reconnect right there.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const calls: string[] = [];

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const account = { id: 'acc-1', kind: 'agent', position: 1, email: 'agent@example.test', connected: false, services: {}, watchEmail: false, sendEmail: false, lastVerified: null };
  const status = { slots: { agent: {}, user: {} }, accounts: [account], maxPerKind: 5, lastActivity: null, todayActivity: { reads: 0, writes: 0 } };
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    request: vi.fn(async (path: string) => {
      calls.push(path);
      return path.endsWith('/status') ? { ok: true, data: status } : { ok: false, error: 'sign-in refused' };
    }),
  });
});

import { GoogleWorkspaceSettings } from '../components/GoogleWorkspaceSettings';
import { MicrosoftWorkspaceSettings } from '../components/MicrosoftWorkspaceSettings';

beforeEach(() => { calls.length = 0; window.localStorage.clear(); });

describe.each([['google', GoogleWorkspaceSettings], ['microsoft', MicrosoftWorkspaceSettings]] as const)('the closed %s card', (provider, Card) => {
  it('reconnects a disconnected account without being opened', async () => {
    render(<Card />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(calls).toContain(`/${provider}/connect?accountId=acc-1`));
    expect(await screen.findByText('sign-in refused')).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });
});
