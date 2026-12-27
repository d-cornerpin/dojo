// The Sign out button in Settings, Security asks the server to clear its cookies, deletes the
// stored token and leaves the dashboard signed out. A sign-out the server did not get is told, and nothing is forgotten.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AuthProvider, useAuth } from '../hooks/useAuth';
import { SecurityTab } from '../components/settings/SecurityTab';

const Shows = () => <div>{useAuth().isAuthenticated ? 'signed in' : 'signed out'}</div>;

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

describe('sign out ends the session', () => {
  it('clears the token and the server session', async () => {
    localStorage.setItem('dojo_token', 'a-token');
    const fetch = vi.fn(async (url: string, _init?: RequestInit) =>
      new Response(JSON.stringify(url === '/api/config/data-exits'
        ? { ok: true, data: [] }
        : { ok: true, data: { authenticated: true, userId: 'admin' } }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    render(<AuthProvider><Shows /><SecurityTab /></AuthProvider>);
    await screen.findByText('signed in');

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByText('signed out')).toBeTruthy();
    expect(localStorage.getItem('dojo_token')).toBeNull();
    expect(fetch.mock.calls.some(([url, init]) => url === '/api/auth/logout' && init?.method === 'POST')).toBe(true);
  });

  it('says so when the server was not reached', async () => {
    localStorage.setItem('dojo_token', 'a-token');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/auth/logout') throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ ok: true, data: url === '/api/config/data-exits' ? [] : { authenticated: true } }), { status: 200 });
    }));
    render(<AuthProvider><Shows /><SecurityTab /></AuthProvider>);
    await screen.findByText('signed in');

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByText(/You are still signed in. The Dojo could not be reached/)).toBeTruthy();
    expect(screen.getByText('signed in')).toBeTruthy();
    expect(localStorage.getItem('dojo_token')).toBe('a-token');
  });
});
