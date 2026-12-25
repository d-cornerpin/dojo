// A Google or Microsoft card with a disconnected account opens by itself, and offers Reconnect closed as well.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const calls: string[] = [];

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const account = { id: 'acc-1', kind: 'agent', position: 1, email: 'agent@example.test', connected: false, services: {}, watchEmail: false, sendEmail: false, lastVerified: null };
  const status = { slots: { agent: {}, user: {} }, accounts: [account], maxPerKind: 5, lastActivity: null, todayActivity: { reads: 0, writes: 0 }, officeTools: { status: 'installed', error: null } };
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
  it('opens for a disconnected account, and reconnects it closed', async () => {
    render(<Card />);
    const head = await screen.findByRole('button', { name: /^Agent's/ });
    expect(head.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(head);
    expect(head.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: /^Reconnect / }));
    await waitFor(() => expect(calls).toContain(`/${provider}/connect?accountId=acc-1`));
    expect(await screen.findByText('sign-in refused')).toBeTruthy();
  });
});
