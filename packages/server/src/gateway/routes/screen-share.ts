// Screen Share routes (JWT-protected via the mount): status, enable, disable, saved VNC password, the Mac's sign-in.

import { Hono } from 'hono';
import { createLogger } from '../../logger.js';
import {
  getStatus,
  enable,
  disable,
  saveVncPassword,
  getSavedVncPassword,
  clearSavedVncPassword,
  setMacAccount,
  macSignIn,
  isScreenShareEnabled,
} from '../../screen-share/manager.js';

const logger = createLogger('screen-share-routes');
const screenShareRouter = new Hono();

// GET /status (feature and service state; never returns the password)
screenShareRouter.get('/status', async (c) => {
  return c.json({ ok: true, data: await getStatus() });
});

// POST /enable (use existing Screen Sharing or turn it on; no password is stored)
screenShareRouter.post('/enable', async (c) => {
  try {
    const result = await enable();
    return c.json({ ok: true, data: result });
  } catch (err) {
    logger.error('enable failed', { error: err instanceof Error ? err.message : String(err) });
    return c.json({ ok: false, error: 'Enable failed' }, 500);
  }
});

// POST /disable (reverts macOS Screen Sharing only if the dojo enabled it)
screenShareRouter.post('/disable', async (c) => {
  try {
    const result = await disable();
    return c.json({ ok: true, data: { success: result.ok, status: result.status, error: result.error } });
  } catch (err) {
    logger.error('disable failed', { error: err instanceof Error ? err.message : String(err) });
    return c.json({ ok: false, error: 'Disable failed' }, 500);
  }
});

// GET /vnc-password (the saved password or null, for auto-fill; and whether the Mac's sign-in is saved)
screenShareRouter.get('/vnc-password', (c) => {
  return c.json({ ok: true, data: { password: getSavedVncPassword(), macSignIn: macSignIn() } });
});

// POST /vnc-password (save after a successful connect)
screenShareRouter.post('/vnc-password', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!password) return c.json({ ok: false, error: 'password is required' }, 400);
  saveVncPassword(password);
  return c.json({ ok: true, data: { saved: true } });
});

// DELETE /vnc-password (forget the saved password)
screenShareRouter.delete('/vnc-password', (c) => {
  clearSavedVncPassword();
  return c.json({ ok: true, data: { saved: false } });
});

// GET /mac-account (what the card in Settings, Security says; asks the Mac nothing)
screenShareRouter.get('/mac-account', (c) => {
  return c.json({ ok: true, data: { enabled: isScreenShareEnabled(), macSignIn: macSignIn() } });
});

// POST /mac-account (kept sealed for the bridge; no route gives it back)
screenShareRouter.post('/mac-account', async (c) => {
  const body = await c.req.json().catch(() => null);
  const password = body?.password, username = typeof body?.username === 'string' ? body.username.trim() : '';
  const fits = (v: unknown): v is string => typeof v === 'string' && v !== '' && Buffer.byteLength(v) < 64;   // macOS's own limit here
  if (!fits(username) || !fits(password)) return c.json({ ok: false, error: 'Enter the Mac user name and password, each shorter than 64 characters.' }, 400);
  setMacAccount({ username, password });
  return c.json({ ok: true, data: { macSignIn: macSignIn() } });
});

screenShareRouter.delete('/mac-account', (c) => {
  setMacAccount('none');
  return c.json({ ok: true, data: { macSignIn: macSignIn() } });
});

export { screenShareRouter };
