// While a sign-in waits, its card says where to go on, even folded, for as long as the server takes the sign-in back.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

// What the server says of the accounts: none yet, the one that signed in, or a read that fails.
const net = vi.hoisted(() => ({ accounts: [] as object[], down: false }));

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const status = { slots: { agent: {}, user: {} }, maxPerKind: 5, lastActivity: null, todayActivity: { reads: 0, writes: 0 } };
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    request: vi.fn(async (path: string) => {
      if (!path.endsWith('/status')) return { ok: true, data: { authUrl: 'https://sign-in.example.test/go' } };
      return net.down ? { ok: false, error: 'no answer' } : { ok: true, data: { ...status, accounts: net.accounts } };
    }),
  });
});

import * as api from '../lib/api';
import { GoogleWorkspaceSettings } from '../components/GoogleWorkspaceSettings';
import { MicrosoftWorkspaceSettings } from '../components/MicrosoftWorkspaceSettings';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); Object.assign(net, { accounts: [], down: false }); });

// The clock moves a question's gap at a time, and the next one is only set once the last has its answer.
const pass = async (ms: number) => {
  for (let left = ms; ; left -= 3000) {
    await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(left, 3000)); });
    await act(async () => { await Promise.all(vi.mocked(api.request).mock.results.map((r) => r.value)); });
    if (left <= 3000) return;
  }
};

describe.each([['Google', GoogleWorkspaceSettings], ['Microsoft', MicrosoftWorkspaceSettings]] as const)('the %s card', (name, Card) => {
  it('keeps the sign-in address at hand for ten minutes, then says it did not happen', async () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'open').mockReturnValue(null);   // the window never opens
    render(<Card />);
    await pass(0);
    const title = `User's ${name} Accounts`;

    fireEvent.click(screen.getByRole('button', { name: `Sign in, ${title}` }));
    await pass(0);
    const link = screen.getByRole('link', { name: 'continue here' });
    expect(link.getAttribute('href')).toBe('https://sign-in.example.test/go');
    fireEvent.click(screen.getByRole('button', { name: title }));   // folded again
    expect(screen.getByRole('button', { name: title }).getAttribute('aria-expanded')).toBe('false');
    expect(link.closest('[hidden]')).toBeNull();

    await pass(9 * 60_000);
    expect(screen.getByRole('link', { name: 'continue here' })).toBeTruthy();
    await pass(63_000);   // the first question after the ten minutes
    expect(screen.queryByRole('link', { name: 'continue here' })).toBeNull();
    expect(screen.getByText('Not signed in. Try again.').closest('[hidden]')).toBeNull();
    expect((screen.getByRole('button', { name: `Sign in, ${title}` }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows an account that signed in just before the end, however late the status can be read', async () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'open').mockReturnValue(null);
    render(<Card />);
    await pass(0);
    fireEvent.click(screen.getByRole('button', { name: `Sign in, User's ${name} Accounts` }));
    await pass(9 * 60_000 + 58_000);

    net.accounts = [{ id: 'mine', kind: 'user', position: 1, email: 'mine@example.test', connected: true, services: {}, watchEmail: false, sendEmail: false, lastVerified: '2026-01-02' }];
    net.down = true;
    await pass(30_000);
    expect(screen.queryByText('Not signed in. Try again.')).toBeNull();
    net.down = false;
    await pass(3000);

    expect(screen.getAllByText('mine@example.test').length).toBeGreaterThan(0);
    expect(screen.queryByText('Not signed in. Try again.')).toBeNull();
    expect(screen.queryByRole('link', { name: 'continue here' })).toBeNull();
  });

  it('can be cancelled, and the sign-in started again', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    render(<Card />);
    const signIn = await screen.findByRole('button', { name: `Sign in, User's ${name} Accounts` }) as HTMLButtonElement;
    fireEvent.click(signIn);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('link', { name: 'continue here' })).toBeNull();
    expect(screen.queryByText('Not signed in. Try again.')).toBeNull();
    expect(signIn.disabled).toBe(false);
  });
});
