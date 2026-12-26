// The session cookie signs a request in only when it comes from the Dojo's own pages (or from no page at all), so a
// page on another port or a neighbouring sub-domain of the same host cannot ride the owner's session. A Bearer header
// is good from anywhere but a sandboxed page.
import { describe, it, expect, vi } from 'vitest';
import { Hono } from 'hono';

vi.mock('../../config/loader.js', async (orig) => ({
  ...(await orig<typeof import('../../config/loader.js')>()),
  getJwtSecret: () => 'test-secret',
}));

import { requestToken } from '../middleware/auth.js';

const app = new Hono().get('/t', (c) => c.text(requestToken(c) ?? 'none'));
const tokenOf = async (headers: Record<string, string>) => (await app.request('/t', { headers })).text();
const cookie = { Cookie: 'csrf=x; token=tok' };

describe('a live connection signs in only from the Dojo\'s own pages', () => {
  it('reads the cookie with no Origin', async () => {
    expect(await tokenOf({ ...cookie, Host: 'localhost:3001' })).toBe('tok');
  });

  it('reads the cookie from the page served on the request\'s own host and port', async () => {
    expect(await tokenOf({ ...cookie, Host: 'localhost:3001', Origin: 'http://localhost:3001' })).toBe('tok');
    expect(await tokenOf({ ...cookie, Host: '192.168.1.20:3001', Origin: 'http://192.168.1.20:3001' })).toBe('tok');
    expect(await tokenOf({ ...cookie, Host: 'localhost:3001', 'X-Forwarded-Host': 'dojo.tunnel.example', Origin: 'https://dojo.tunnel.example' })).toBe('tok');
  });

  it('reads the cookie through a tunnel that keeps the public Host and forwards no host', async () => {
    expect(await tokenOf({ ...cookie, Host: 'dojo.tunnel.example', Origin: 'https://dojo.tunnel.example' })).toBe('tok');
  });

  it('reads the cookie through the dev proxy, on an HTTP call and on a socket upgrade', async () => {
    // HTTP: the proxy rewrites Host and forwards the original one.
    expect(await tokenOf({ ...cookie, Host: 'localhost:3001', 'X-Forwarded-Host': '192.168.1.20:3000', 'X-Forwarded-Port': '3000', Origin: 'http://192.168.1.20:3000' })).toBe('tok');
    // Socket: the proxy rewrites Host and forwards the original one, here a tunnel's.
    expect(await tokenOf({ ...cookie, Host: 'localhost:3001', 'X-Forwarded-Host': 'dojo.tunnel.example', 'X-Forwarded-Port': '80', 'X-Forwarded-Proto': 'ws', Origin: 'https://dojo.tunnel.example' })).toBe('tok');
  });

  it('does not read the cookie from another port or a neighbouring sub-domain', async () => {
    expect(await tokenOf({ ...cookie, Host: 'localhost:3001', Origin: 'http://localhost:8080' })).toBe('none');
    expect(await tokenOf({ ...cookie, Host: 'localhost:3001', 'X-Forwarded-Port': '3000', Origin: 'http://localhost:8080' })).toBe('none');
    // A forwarded port alone names no page.
    expect(await tokenOf({ ...cookie, Host: 'localhost:3001', 'X-Forwarded-Port': '3000', Origin: 'http://other.example:3000' })).toBe('none');
    expect(await tokenOf({ ...cookie, Host: 'dojo.tunnel.example', Origin: 'https://other.tunnel.example' })).toBe('none');
    expect(await tokenOf({ ...cookie, Host: 'localhost:3001', 'X-Forwarded-Host': 'dojo.tunnel.example', Origin: 'https://other.tunnel.example' })).toBe('none');
  });

  it('reads a Bearer header from any origin but a sandboxed page', async () => {
    expect(await tokenOf({ Authorization: 'Bearer tok', Host: 'localhost:3001', Origin: 'http://localhost:8080' })).toBe('tok');
    expect(await tokenOf({ Authorization: 'Bearer tok', Host: 'localhost:3001', Origin: 'null' })).toBe('none');
  });
});
