// The web requests, the live feed, voice and screen sharing admit a session by the same check.

import { describe, it, expect, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { Hono } from 'hono';
import type { WSContext } from 'hono/ws';

vi.mock('../../config/loader.js', async (orig) => ({
  ...(await orig<typeof import('../../config/loader.js')>()),
  getJwtSecret: () => 'test-secret',
}));
vi.mock('../../screen-share/manager.js', () => ({ isScreenShareEnabled: () => true }));

import { authMiddleware } from '../middleware/auth.js';
import { verifyAndTrackClient } from '../ws.js';
import { createVncBridge } from '../../screen-share/bridge.js';
import { verifyAndOpenVoiceSession } from '../../voice/voice-ws.js';

const bad = {
  expired: jwt.sign({ userId: 'admin', exp: Math.floor(Date.now() / 1000) - 60 }, 'test-secret'),
  foreign: jwt.sign({ userId: 'admin' }, 'another-secret'),
};
const web = new Hono().use(authMiddleware).get('/api/thing', (c) => c.text('in'));
const closedBy = (open: (ws: WSContext) => unknown): number[] => {
  const closed: number[] = [];
  open({ close: (code: number) => { closed.push(code); }, send: () => {} } as unknown as WSContext);
  return closed;
};

describe.each(Object.entries(bad))('a %s token', (_kind, token) => {
  it('is refused at every door', async () => {
    expect((await web.request('/api/thing', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);
    expect(closedBy((ws) => verifyAndTrackClient(ws, token))).toEqual([1008]);
    expect(closedBy((ws) => verifyAndOpenVoiceSession(ws, token, 'primary'))).toEqual([1008]);
    expect(closedBy((ws) => createVncBridge(token).open(ws))).toEqual([1008]);
  });
});
