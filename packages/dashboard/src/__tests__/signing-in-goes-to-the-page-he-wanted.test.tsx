// A link opened without a session is where the password leads, and Back does not bring the form back.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { App } from '../App';
import { AuthProvider } from '../hooks/useAuth';
import { Login } from '../pages/Login';

vi.mock('../pages/Setup', () => ({ Setup: () => <div>the page he wanted</div> }));
vi.mock('../components/orb/DojoOrb', () => ({ DojoOrb: () => null }));

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const Where = () => {
  const at = useLocation();
  const navigate = useNavigate();
  return <><output>{at.pathname + at.search}</output><button onClick={() => navigate(-1)}>Back</button></>;
};

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

const signIn = async (from: string, page = <><App /><Where /></>) => {
  let signedIn = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/auth/login') { signedIn = true; return json(200, { ok: true, data: { token: 'a.b.c' } }); }
    if (url === '/api/auth/me' && !signedIn) return json(401, { ok: false, error: 'Authentication required' });
    return json(200, { ok: true, data: { isFirstRun: false, steps: {} } });
  }));
  render(<MemoryRouter initialEntries={[from]}>{page}</MemoryRouter>);
  fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'open sesame' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
};

describe('signing in', () => {
  it('returns to the address asked for, with no form behind Back', async () => {
    await signIn('/setup?open=abc');
    expect(await screen.findByText('the page he wanted')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('/setup?open=abc');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('/setup?open=abc'));
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it.each(['//example.com/steal', '/\\example.com', '/\t/example.com', '//', 'https://example.com'])('never leaves this dashboard: %j', async (next) => {
    await signIn(
      `/login?next=${encodeURIComponent(next)}`,
      <AuthProvider><Routes><Route path="/login" element={<Login />} /><Route path="*" element={<Where />} /></Routes></AuthProvider>,
    );
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('/'));
  });
});
