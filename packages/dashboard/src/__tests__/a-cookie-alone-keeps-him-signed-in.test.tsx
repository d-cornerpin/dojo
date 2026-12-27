// A browser that has lost its stored token still asks the server, where the session cookie counts.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AuthProvider, useAuth } from '../hooks/useAuth';

const Shows = () => {
  const { isAuthenticated, isLoading } = useAuth();
  return <div>{isLoading ? 'loading' : isAuthenticated ? 'signed in' : 'signed out'}</div>;
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const mount = () => render(<AuthProvider><Shows /></AuthProvider>);

afterEach(() => { vi.unstubAllGlobals(); });

describe('no stored token', () => {
  it('is signed in when the server says so', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { ok: true, data: { authenticated: true } })));
    mount();
    expect(await screen.findByText('signed in')).toBeTruthy();
  });

  it('is signed out without a page load when the server says no', async () => {
    const location = { pathname: '/activity', search: '', href: '/activity' };
    vi.stubGlobal('location', location);
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { ok: false, error: 'Authentication required' })));
    mount();
    expect(await screen.findByText('signed out')).toBeTruthy();
    expect(location.href).toBe('/activity');
  });
});
