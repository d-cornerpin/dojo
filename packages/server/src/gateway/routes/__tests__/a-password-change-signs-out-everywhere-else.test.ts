// A new password voids every earlier session and closes the open dashboard sockets; the browser that changed it
// is handed a new session in the same answer.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import bcrypt from 'bcrypt';

import { authRouter } from '../auth.js';
import { authMiddleware } from '../../middleware/auth.js';
import { verifyAndTrackClient } from '../../ws.js';
import { setDashboardPassword } from '../../../config/loader.js';

const app = new Hono().use('/api/*', authMiddleware).route('/api/auth', authRouter);
const post = (path: string, body: unknown, token?: string): Response | Promise<Response> => app.request(path, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
});
const me = (token: string): Response | Promise<Response> => app.request('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } });
const signIn = async (password: string): Promise<string> =>
  ((await (await post('/api/auth/login', { password })).json()) as { data: { token: string } }).data.token;

describe('a password change', () => {
  beforeEach(() => setDashboardPassword(bcrypt.hashSync('first-password', 4)));

  it('leaves only the browser that made it signed in', async () => {
    const mine = await signIn('first-password');
    const other = await signIn('first-password');
    const socket = { send: vi.fn(), close: vi.fn() };
    verifyAndTrackClient(socket as never, other);

    const changed = await post('/api/auth/change-password', { currentPassword: 'first-password', newPassword: 'second-password' }, mine);

    expect(changed.status).toBe(200);
    expect((await me(other)).status).toBe(401);
    expect((await me(changed.headers.get('X-Dojo-Token')!)).status).toBe(200);
    expect(socket.close).toHaveBeenCalledWith(1001, 'Signed out');
  });

  it('refuses a sign-in whose old password was still being checked when the change landed', async () => {
    const mine = await signIn('first-password');
    const real = bcrypt.compare.bind(bcrypt);
    const compare = vi.spyOn(bcrypt, 'compare').mockImplementationOnce(async (data, hash) => {
      const matched = await real(data, hash);
      await post('/api/auth/change-password', { currentPassword: 'first-password', newPassword: 'second-password' }, mine);
      return matched;
    });

    const late = await post('/api/auth/login', { password: 'first-password' });
    compare.mockRestore();

    expect(late.status).toBe(401);
    expect(late.headers.get('Set-Cookie')).toBeNull();
  });
});
