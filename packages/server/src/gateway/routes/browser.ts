import { Hono, type Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { getPrimaryAgentId } from '../../config/platform.js';
import { closeLive, liveBrowser, revokeViewers } from '../../agent/browser/live.js';
import { accounts, configureAccount } from '../../agent/browser/profiles.js';
import { inputSchema } from '../../agent/browser/control.js';
import { BrowserFault, origin } from '../../agent/browser/observe.js';
import { requestToken } from '../middleware/auth.js';

// All routes deliberately use the ordinary /api auth, origin and CSRF checks.
// The CSRF cookie remains stable across JWT refreshes. The viewer id stays in memory.
function device(c: Context) {
  return createHash('sha256')
    .update(getCookie(c, 'csrf') || requestToken(c) || '')
    .digest('hex');
}
export function disconnectBrowser(c?: Context) {
  revokeViewers(c ? device(c) : undefined);
}
const id = z.string().uuid();
const command = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('connect'),
    take: z.boolean(),
    width: z.number().int().min(320).max(760).optional(),
    request: z.string().max(80).optional(),
    recover: z.string().uuid().optional(),
  }),
  z.object({ op: z.literal('switch'), id, tab: z.string().regex(/^t[0-9]+$/) }),
  z.object({ op: z.literal('frame'), id, after: z.number().int().nonnegative() }),
  z.object({
    op: z.literal('input'),
    id,
    epoch: z.number().int().nonnegative(),
    seq: z.number().int().positive(),
    event: inputSchema,
  }),
  z.object({
    op: z.literal('answer'),
    id,
    token: z.string().uuid(),
    yes: z.boolean(),
    text: z.string().max(1024).optional(),
  }),
  z.object({ op: z.literal('controls'), id }),
  z.object({ op: z.literal('sites'), id }),
  z.object({ op: z.literal('window'), id }),
  z.object({ op: z.literal('remember'), id, label: z.string().trim().min(1).max(48) }),
  z.object({ op: z.literal('forgetSite'), id, site: z.string().max(2048) }),
  z.object({ op: z.literal('leave'), id, resume: z.boolean() }),
  z.object({ op: z.literal('close') }),
  z.object({ op: z.literal('account'), change: z.enum(['select', 'create', 'forget']), value: z.string().max(48) }),
]);
export const browserRouter = new Hono();

browserRouter.use('*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  await next();
});
browserRouter.get('/status', (c) => {
  const agent = getPrimaryAgentId();
  const s = liveBrowser(agent);
  const tab = s?.active;
  return c.json({
    ok: true,
    data: {
      enabled: true,
      agent,
      active: !!tab,
      current: tab?.id,
      tabs: s?.ownerTabs ?? [],
      open: !!s,
      request: s?.request ? { id: s.request.id, reason: s.request.reason } : undefined,
      visible: s?.visible ?? false,
      site: tab ? origin(tab.page.url()) : '',
      paused: s?.control.paused ?? false,
      signInProblem: s?.signInProblem,
      ...accounts(agent),
    },
  });
});
browserRouter.post('/control', async (c) => {
  const fail = (error: string) => c.json({ ok: false, error }, 409);
  const originHeader = c.req.header('Origin') ?? '';
  const host = (c.req.header('X-Forwarded-Host')?.split(',')[0] ?? c.req.header('Host') ?? '').trim().toLowerCase();
  const url = URL.canParse(originHeader) ? new URL(originHeader) : null;
  if (
    !url ||
    url.host !== host ||
    !(url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    return c.json({ ok: false, error: 'Use a secure dashboard connection or localhost for the browser.' }, 403);
  const body = command.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return fail('Invalid browser request.');
  const a = body.data;
  const agent = getPrimaryAgentId();
  const owner = device(c);
  const s = liveBrowser(agent);
  try {
    if (a.op === 'account') {
      if (s) return fail('End the active browser before switching accounts.');
      return c.json({ ok: true, data: configureAccount(agent, a.change, a.value) });
    }
    if (!s) return fail('The browser has ended.');
    if (a.op === 'close') {
      await closeLive(agent);
    } else if (a.op === 'connect') {
      if (a.request && a.request !== s.request?.id) return fail('This request is no longer waiting.');
      if (a.recover && !s.control.canRecover(owner, a.recover)) return fail('Control moved to another device.');
      const id = await s.connect(owner, a.take, a.width, a.recover, a.request);
      return c.json({ ok: true, data: { id } });
    } else if (a.op === 'switch') {
      const id = await s.switchOwnerTab(owner, a.id, a.tab);
      return c.json({ ok: true, data: { id } });
    } else if (a.op === 'frame') {
      const f = await s.control.wait(owner, a.id, a.after, c.req.raw.signal);
      c.header('X-View-Controls', [s.control.dialog?.token, s.control.field?.id].join('/'));
      if (!f || f.seq <= a.after) return c.body(null, 204);
      c.header('Content-Type', 'image/jpeg');
      c.header('X-View-Seq', String(f.seq));
      c.header('X-View-Site', f.site);
      c.header('X-View-Epoch', String(f.epoch));
      return c.body(new Uint8Array(f.jpeg));
    } else if (a.op === 'controls') {
      s.control.read(owner, a.id);
      return c.json({ ok: true, data: { field: s.control.field, dialog: s.control.dialog } });
    } else if (a.op === 'sites') {
      s.control.read(owner, a.id);
      if (!s.control.paused) return fail('Take over first.');
      return c.json({ ok: true, data: await s.sites() });
    } else if (a.op === 'answer') {
      await s.control.answer(owner, a.id, a.token, a.yes, a.text);
    } else if (a.op === 'window' || a.op === 'remember' || a.op === 'forgetSite') {
      await s.exclusive(async () => {
        s.control.read(owner, a.id);
        if (!s.control.paused || s.control.dialog) throw Error('Return to the page.');
        if (a.op === 'remember') return s.remember(a.label);
        if (a.op === 'forgetSite') return s.forgetSite(a.site);
        await s.control.detach();
        await s.openWindow(c.req.raw.signal);
      });
    } else if (a.op === 'input') {
      await s.control.input(owner, a.id, a.epoch, a.seq, a.event);
    } else {
      const continued = await s.release(owner, a.id, a.resume);
      return c.json({ ok: true, data: { continued } });
    }
    return c.json({ ok: true, data: null });
  } catch (error) {
    if (error instanceof BrowserFault && a.op !== 'input') return fail(error.message);
    if (a.op === 'input' && s?.control.watching)
      return c.json({ ok: false, error: 'Page or field changed. Select the field again.' }, 422);
    return fail(
      a.op === 'forgetSite'
        ? 'Check the site and try again.'
        : a.op === 'account' || a.op === 'remember'
          ? 'Check the name and make sure the account is not in use.'
          : 'Connection changed. Reconnect to the browser.',
    );
  }
});
