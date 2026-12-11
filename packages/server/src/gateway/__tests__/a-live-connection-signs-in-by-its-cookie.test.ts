// The dashboard's live feed, voice and screen sharing sign in with the session the browser already holds (its cookie,
// or a Bearer header for tools). A token in the web address is not read, and a sandboxed page carries none.
import { describe, it, expect, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { Hono } from 'hono';
import type { WSContext } from 'hono/ws';

vi.mock('../../config/loader.js', async (orig) => ({
  ...(await orig<typeof import('../../config/loader.js')>()),
  getJwtSecret: () => 'test-secret',
}));
vi.mock('../../agent/v2/outbound.js', () => ({ recordDashboardDelivery: () => null }));
vi.mock('../../memory/message-store.js', () => ({ readPersistedRow: () => null }));
vi.mock('../../google/reauth-notice.js', () => ({ flushPendingGoogleReauthToast: () => undefined }));
vi.mock('../../screen-share/manager.js', () => ({ isScreenShareEnabled: () => true }));
vi.mock('node:net', () => ({ default: { connect: () => ({ on: () => undefined, destroy: () => undefined }) } }));

import { requestToken } from '../middleware/auth.js';
import { verifyAndTrackClient, removeClient } from '../ws.js';
import { createVncBridge } from '../../screen-share/bridge.js';

const good = jwt.sign({ userId: 'owner' }, 'test-secret');
const app = new Hono().get('/t', (c) => c.text(requestToken(c) ?? 'none'));
const tokenOf = async (url: string, headers: Record<string, string> = {}) => (await app.request(url, { headers })).text();
const fakeWs = () => { const closed: number[] = []; return { closed, ws: { close: (code: number) => { closed.push(code); }, send: () => {} } as unknown as WSContext }; };

describe('a live connection signs in by its cookie', () => {
  it('reads the Bearer header or the cookie, never the address, and nothing from a sandboxed page', async () => {
    expect(await tokenOf('/t', { Cookie: `csrf=x; token=${good}` })).toBe(good);
    expect(await tokenOf('/t', { Authorization: `Bearer ${good}` })).toBe(good);
    expect(await tokenOf(`/t?token=${good}`)).toBe('none');
    expect(await tokenOf('/t', { Cookie: `token=${good}`, Origin: 'null' })).toBe('none');
  });
  it('the live feed opens with a token and closes 1008 without one', () => {
    const a = fakeWs(); expect(verifyAndTrackClient(a.ws, good)).toBe(true); removeClient(a.ws);
    const b = fakeWs(); expect(verifyAndTrackClient(b.ws, null)).toBe(false); expect(b.closed).toEqual([1008]);
  });
  it('screen sharing opens with a token and closes 1008 without one', () => {
    const a = fakeWs(); createVncBridge(good).open(a.ws); expect(a.closed).toEqual([]);
    const b = fakeWs(); createVncBridge(null).open(b.ws); expect(b.closed).toEqual([1008]);
  });
});
