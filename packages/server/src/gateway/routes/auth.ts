import { Hono } from 'hono';
import bcrypt from 'bcrypt';
import { getDashboardPasswordHash, setDashboardPassword } from '../../config/loader.js';
import { LoginSchema, ChangePasswordSchema } from '../../config/schema.js';
import { disconnectBrowser } from './browser.js';
import { issueSession } from '../middleware/auth.js';
import { createLogger } from '../../logger.js';
import { closeDashboardSockets } from '../ws.js';
import { closeVoiceSockets } from '../../voice/voice-ws.js';
import { closeViewers } from '../../screen-share/bridge.js';
import type { AppEnv } from '../server.js';

const logger = createLogger('auth');

const SALT_ROUNDS = 12;

const authRouter = new Hono<AppEnv>();

// POST /login
authRouter.post('/login', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = LoginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Password is required' }, 400);
  }

  const { password } = parsed.data;
  const storedHash = getDashboardPasswordHash();

  // First run: no password set yet, so this one becomes it.
  if (!storedHash) {
    const hash = await bcrypt.hash(password, SALT_ROUNDS);
    // Another first sign-in may have saved during the hash; only one password can win.
    if (getDashboardPasswordHash()) return c.json({ ok: false, error: 'A password was just set. Sign in with it.' }, 409);
    setDashboardPassword(hash);
    logger.info('Initial dashboard password set');
  } else if (!(await bcrypt.compare(password, storedHash)) || getDashboardPasswordHash() !== storedHash) {
    // The second half: a password changed during the compare makes this the old one.
    logger.warn('Failed login attempt');
    return c.json({ ok: false, error: 'Invalid password' }, 401);
  } else {
    logger.info('Successful login');
  }

  const session = issueSession(c);
  c.header('Cache-Control', 'no-store'); c.header('Pragma', 'no-cache');
  return c.json({ ok: true, data: session });
});

// POST /logout: the browser drops its session cookies.
authRouter.post('/logout', (c) => {
  disconnectBrowser(c);
  c.header('Set-Cookie', 'token=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0', { append: true });
  c.header('Set-Cookie', 'csrf=; Path=/; SameSite=Strict; Max-Age=0', { append: true });
  return c.json({ ok: true, data: null });
});

// POST /change-password
authRouter.post('/change-password', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = ChangePasswordSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'Current password and new password (min 8 chars) required' }, 400);
  }

  const { currentPassword, newPassword } = parsed.data;
  const storedHash = getDashboardPasswordHash();

  if (!storedHash) {
    return c.json({ ok: false, error: 'No password set. Use login to set initial password.' }, 400);
  }

  const valid = await bcrypt.compare(currentPassword, storedHash);
  if (!valid) {
    return c.json({ ok: false, error: 'Current password is incorrect' }, 400);   // 401 means a dead session and signs out
  }

  const hash = await bcrypt.hash(newPassword, SALT_ROUNDS);
  if (getDashboardPasswordHash() !== storedHash) {
    return c.json({ ok: false, error: 'The password was changed while this was being saved. Try again.' }, 409);
  }
  setDashboardPassword(hash);
  disconnectBrowser();
  // Every earlier session is now void: this browser gets a new one, and the open sockets are made to ask again.
  c.header('X-Dojo-Token', issueSession(c).token);
  c.header('Cache-Control', 'no-store');
  closeDashboardSockets();
  closeVoiceSockets();
  closeViewers('Signed out');

  logger.info('Dashboard password changed');
  return c.json({ ok: true, data: { message: 'Password changed successfully' } });
});

// GET /me
authRouter.get('/me', (c) => {
  const userId = c.get('userId') ?? 'admin';
  return c.json({ ok: true, data: { authenticated: true, userId } });
});

export { authRouter };
