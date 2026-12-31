// The orb at sign-in greets, stays as it is while he waits, and is confused by a wrong password.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../hooks/useAuth';
import { Login } from '../pages/Login';

const orb = vi.hoisted(() => ({ setEmotion: vi.fn() }));
vi.mock('../components/orb/OrbProvider', () => ({ OrbProvider: ({ children }: { children: React.ReactNode }) => children, useDojoOrb: () => orb }));
vi.mock('../components/orb/DojoOrb', () => ({ DojoOrb: () => null }));

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('the sign-in orb', () => {
  it('keeps its greeting until a password is wrong', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { ok: false, error: 'Invalid password' })));
    render(<MemoryRouter initialEntries={['/login']}><AuthProvider><Login /></AuthProvider></MemoryRouter>);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(orb.setEmotion.mock.calls).toEqual([['excited']]);
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong' } });
    vi.useRealTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText('Invalid password');
    expect(orb.setEmotion).toHaveBeenLastCalledWith('confused');
  });
});
