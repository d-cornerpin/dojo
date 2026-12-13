// A page served on another localhost port sends the owner's cookie, but the browser must not let it read
// the answer: the server grants no cross-origin access to anyone.

import { describe, it, expect, vi } from 'vitest';
import bcrypt from 'bcrypt';

const hash = bcrypt.hashSync('a-test-password', 4);
vi.mock('../../config/loader.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getJwtSecret: () => 'test-secret-for-origins',
  getDashboardPasswordHash: () => hash,
}));

const { createServer } = await import('../server.js');
const app = createServer().app;

async function signIn(): Promise<string> {
  const login = await app.request('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'a-test-password' }),
  });
  return ((await login.json()) as { data: { token: string } }).data.token;
}

describe('a page on another port cannot read the dojo', () => {
  it.each(['http://localhost:3000', 'http://localhost:5173'])('gives %s no read access to a signed-in answer', async (origin) => {
    const token = await signIn();
    const res = await app.request('/api/auth/me', { headers: { Cookie: `token=${token}`, Origin: origin } });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('answers a preflight from another port without granting access', async () => {
    const res = await app.request('/api/auth/me', {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:3000', 'Access-Control-Request-Method': 'GET' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});
