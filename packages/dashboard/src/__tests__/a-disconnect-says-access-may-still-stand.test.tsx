// After Disconnect the card says that the Dojo's access may still stand on the provider's side, and where to remove it.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const { answer } = vi.hoisted(() => ({ answer: { ok: true as boolean } }));

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const disconnected = async () => answer.ok ? { ok: true, data: {} } : { ok: false, error: 'It did not work.' };
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getGithubStatus: vi.fn(async () => ({ ok: true, data: {
      connected: true, login: 'octocat', scope: 'public_repo', connectedAt: null, lastOkAt: null,
      lastError: null, reauthRequired: false, clientIdConfigured: true,
      loginInProgress: false, userCode: null, verificationUri: null,
    } })),
    disconnectGithub: vi.fn(disconnected),
    request: vi.fn(async (path: string) => path.endsWith('/status')
      ? { ok: true, data: { slots: { agent: {}, user: {} }, maxPerKind: 2, lastActivity: null, todayActivity: { reads: 0, writes: 0 }, accounts: [
        { id: 'agent', kind: 'agent', position: 1, email: 'first@example.com', enabled: true, connected: true, services: {}, watchEmail: false, sendEmail: false, lastVerified: null },
      ] } }
      : disconnected()),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value };
});

import { GitHubSettings } from '../components/GitHubSettings';
import { GoogleWorkspaceSettings } from '../components/GoogleWorkspaceSettings';

const disconnectGoogle = async (): Promise<void> => {
  render(<GoogleWorkspaceSettings />);
  fireEvent.click(await screen.findByRole('button', { name: /^Agent's/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Manage first@example.com' }));
  fireEvent.click(screen.getByText('Disconnect'));
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
};

describe('after a disconnect', () => {
  it('the GitHub card names the page where the access is removed', async () => {
    answer.ok = true;
    render(<GitHubSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText(/may still stand at GitHub/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'https://github.com/settings/applications' })).toBeTruthy();
  });

  it('the Google card names the address and the page where the access is removed', async () => {
    answer.ok = true;
    await disconnectGoogle();
    expect(await screen.findByText(/first@example\.com is disconnected.*may still stand at Google/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'https://myaccount.google.com/connections' })).toBeTruthy();
  });

  it('a disconnect that failed says only that', async () => {
    answer.ok = false;
    await disconnectGoogle();
    expect(await screen.findByText('It did not work.')).toBeTruthy();
    expect(screen.queryByText(/may still stand/)).toBeNull();
  });
});
