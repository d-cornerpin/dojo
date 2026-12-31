import { Hono } from 'hono';
import { getDb } from '../../db/connection.js';
import { getProviderCredential } from '../../config/loader.js';
import { createLogger } from '../../logger.js';
import { routeFailure } from './route-failure.js';
import { findOpenRouterProvider, findDeepSeekProvider, readOpenRouterCredits, readDeepSeekBalance } from '../../costs/provider-balance-check.js';
import { setConfigValue } from '../../config/config-value.js';

const logger = createLogger('config-routes');

export const providerBalancesRouter = new Hono();

// GET /api/config/openrouter/credits: fetch OpenRouter account balance. READ ONLY: the warning-threshold
// check is the background check in `costs/provider-balance-check.ts`, on the scheduler's clock; this
// route reads through the same reader and decides nothing.
providerBalancesRouter.get('/openrouter/credits', async (c) => {
  const provider = findOpenRouterProvider();
  if (!provider) {
    return c.json({ ok: false, error: 'No OpenRouter provider configured' }, 404);
  }

  const credential = getProviderCredential(provider.id);
  if (!credential) {
    return c.json({ ok: false, error: 'No API key found for OpenRouter provider' }, 400);
  }

  try {
    const read = await readOpenRouterCredits(credential);
    if (!read.ok) return c.json({ ok: false, error: read.error }, 502);
    return c.json({ ok: true, data: read.data });
  } catch (err) {
    return routeFailure(c, logger, err, { message: 'The OpenRouter balance could not be read. Try again in a minute.' });
  }
});

// GET /api/config/openrouter/threshold: get saved warning threshold
providerBalancesRouter.get('/openrouter/threshold', (c) => {
  const db = getDb();
  const row = db.prepare("SELECT value FROM config WHERE key = 'openrouter_warning_threshold'").get() as { value: string } | undefined;
  return c.json({ ok: true, data: { value: row?.value ?? '' } });
});

// DeepSeek balance + warning threshold, mirroring the OpenRouter pattern. DeepSeek exposes account
// balance at https://api.deepseek.com/user/balance (balance_infos[]: currency, total_balance,
// granted_balance, topped_up_balance).

// GET /api/config/deepseek/balance: fetch DeepSeek account balance
//
// READ ONLY, like the OpenRouter route above: the threshold check is the background check.
providerBalancesRouter.get('/deepseek/balance', async (c) => {
  const provider = findDeepSeekProvider();
  if (!provider) {
    return c.json({ ok: false, error: 'No DeepSeek provider configured' }, 404);
  }

  const credential = getProviderCredential(provider.id);
  if (!credential) {
    return c.json({ ok: false, error: 'No API key found for DeepSeek provider' }, 400);
  }

  try {
    const read = await readDeepSeekBalance(credential);
    if (!read.ok) return c.json({ ok: false, error: read.error }, 502);
    return c.json({ ok: true, data: read.data });
  } catch (err) {
    return routeFailure(c, logger, err, { message: 'The DeepSeek balance could not be read. Try again in a minute.' });
  }
});

// GET /api/config/deepseek/threshold: get saved warning threshold
providerBalancesRouter.get('/deepseek/threshold', (c) => {
  const db = getDb();
  const row = db.prepare("SELECT value FROM config WHERE key = 'deepseek_warning_threshold'").get() as { value: string } | undefined;
  return c.json({ ok: true, data: { value: row?.value ?? '' } });
});

// POST /api/config/deepseek/threshold: save warning threshold
providerBalancesRouter.post('/deepseek/threshold', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body.threshold !== 'number') {
    return c.json({ ok: false, error: 'threshold (number) is required' }, 400);
  }
  if (!Number.isFinite(body.threshold) || body.threshold < 0) {
    return c.json({ ok: false, error: 'threshold must be zero or more' }, 400);
  }
  setConfigValue('deepseek_warning_threshold', String(body.threshold));
  // The latch is NOT reset here: the background check re-arms on its own when the balance sits above the
  // new line, and a balance still under it after a threshold edit is not a new crossing.
  return c.json({ ok: true, data: { value: String(body.threshold) } });
});

// POST /api/config/openrouter/threshold: save warning threshold
providerBalancesRouter.post('/openrouter/threshold', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body.threshold !== 'number') {
    return c.json({ ok: false, error: 'threshold (number) is required' }, 400);
  }
  if (!Number.isFinite(body.threshold) || body.threshold < 0) {
    return c.json({ ok: false, error: 'threshold must be zero or more' }, 400);
  }
  setConfigValue('openrouter_warning_threshold', String(body.threshold));
  return c.json({ ok: true, data: { value: String(body.threshold) } });
});
