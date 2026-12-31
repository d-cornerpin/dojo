import { Hono } from 'hono';
import { getDb } from '../../db/connection.js';
import { clearSecretsCache, getSearchApiKey, getSearchProvider, setSearchConfig } from '../../config/loader.js';
import { ownModel } from '../../memory/writer.js';
import { createLogger } from '../../logger.js';
import { noteRouteFailure } from './route-failure.js';
import { modelsRouter } from './models.js';
import { modelSettingsRouter } from './model-settings.js';
import { providerValidateRouter } from './provider-validate.js';
import { providerBrowseRouter } from './provider-browse.js';
import { providersRouter } from './providers.js';
import { providerEditRouter } from './provider-edit.js';
import { providerBalancesRouter } from './provider-balances.js';
import { identityRouter } from './identity.js';
import { renameAgent, roleNameKeyToIdKey, ROLE_NAME_TO_ID_KEY } from '../../prompt/agent-rename.js';
import { dismissOwnerNotice, ownerToldOf } from '../../healer/owner-notices.js';
import { servedOwnerNotices } from '../../healer/owner-notice-kinds.js';
import { refuseUnfitLocalModel } from '../../agent/local-model-fit.js';
import { refuseAgentModel, MAIN_MODEL_SETTING_KEYS, LOCAL_MODEL_SETTING_KEYS } from '../../agent/main-model-floor.js';
import { setAgentModel, modelKeyAgentId } from '../../agent/model-switch.js';
import { refuseBadClockTime, CLOCK_TIME_SETTING_KEYS } from '../../config/clock-time.js';
import { whereDataLeaves } from '../../services/capability-registry.js';
import { TERMINAL_JOB_STATUS_SQL } from '../../services/media-job-status.js';
import { getConfigValue, setConfigValue } from '../../config/config-value.js';
import { parseSafeSenders, type SafeSender } from '../../services/safe-senders.js';
import { savedList } from '../../services/saved-number.js';
import { bumpToolConfigGeneration } from '../../agent/tool-config-generation.js';
import { broadcast } from '../ws.js';

const logger = createLogger('config-routes');

const configRouter = new Hono();

// Every saved change to a provider or a model (window, limits, abilities, availability) renews the cached tool
// descriptions, and can make a parked agent fit again: a no-fit park gets another look.
for (const doors of ['/providers/*', '/models/*']) configRouter.use(doors, async (c, next) => {
  await next();
  if (c.req.method === 'GET' || !c.res.ok) return;
  bumpToolConfigGeneration();
  await (await import('../../agent/v2/honest-stop-lock.js')).noteModelsChanged();
});

configRouter.route('/', modelsRouter);
configRouter.route('/', modelSettingsRouter);
configRouter.route('/', providerValidateRouter);
configRouter.route('/', providerBrowseRouter);
configRouter.route('/', providersRouter);
configRouter.route('/', providerEditRouter);
configRouter.route('/', providerBalancesRouter);
configRouter.route('/', identityRouter);

// GET /generation-jobs?status=active: list run-once media generation jobs
// (image / audio / music). MERGED with video_jobs so the orb can
// fetch one list covering every generator. Each row is normalized with a
// `kind` field; video rows are tagged kind='video'.
configRouter.get('/generation-jobs', (c) => {
  const db = getDb();
  const statusFilter = c.req.query('status');
  const activeOnly = statusFilter === 'active';

  const genRows = (activeOnly
    ? db.prepare(
        `SELECT id, kind, agent_id, model_id, provider_id, prompt, title, status, started_at, updated_at, finished_at, duration_seconds, cost_usd, error FROM generation_jobs WHERE status NOT IN (${TERMINAL_JOB_STATUS_SQL}) ORDER BY started_at DESC`
      ).all()
    : db.prepare(
        "SELECT id, kind, agent_id, model_id, provider_id, prompt, title, status, started_at, updated_at, finished_at, duration_seconds, cost_usd, error FROM generation_jobs ORDER BY started_at DESC LIMIT 50"
      ).all()) as Array<Record<string, unknown>>;

  const vidRows = (activeOnly
    ? db.prepare(
        `SELECT id, agent_id, model_id, provider_id, prompt, title, status, started_at, updated_at, finished_at, duration_seconds, cost_usd, error FROM video_jobs WHERE status NOT IN (${TERMINAL_JOB_STATUS_SQL}) ORDER BY started_at DESC`
      ).all()
    : db.prepare(
        "SELECT id, agent_id, model_id, provider_id, prompt, title, status, started_at, updated_at, finished_at, duration_seconds, cost_usd, error FROM video_jobs ORDER BY started_at DESC LIMIT 50"
      ).all()) as Array<Record<string, unknown>>;

  const normalize = (r: Record<string, unknown>, kind: string) => ({
    id: r.id,
    kind: (r.kind as string | undefined) ?? kind,
    agentId: r.agent_id,
    modelId: r.model_id,
    providerId: r.provider_id,
    prompt: r.prompt,
    title: r.title,
    status: r.status,
    startedAt: r.started_at,
    updatedAt: r.updated_at,
    finishedAt: r.finished_at,
    durationSeconds: r.duration_seconds,
    costUsd: r.cost_usd,
    error: r.error,
  });

  const data = [...genRows.map((r) => normalize(r, 'image')), ...vidRows.map((r) => normalize(r, 'video'))]
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));

  return c.json({ ok: true, data });
});

// GET /pricing-sync/status: last LiteLLM price-index run (success/failure,
// timestamp, count). Powers the status pill on the Costs page.
configRouter.get('/pricing-sync/status', async (c) => {
  const { getLitellmSyncStatus } = await import('../../services/litellm-pricing-sync.js');
  return c.json({ ok: true, data: getLitellmSyncStatus() });
});

// POST /pricing-sync/run: kick off a LiteLLM refresh on demand. Returns
// the fresh status when the run completes (synchronous, but it's a single
// HTTP fetch + a small loop so well under HTTP timeouts).
configRouter.post('/pricing-sync/run', async (c) => {
  const { syncLitellmPricing } = await import('../../services/litellm-pricing-sync.js');
  const status = await syncLitellmPricing();
  return c.json({ ok: true, data: status });
});

// GET /settings/:key
configRouter.get('/settings/:key', (c) => {
  const key = c.req.param('key');
  return c.json({ ok: true, data: { key, value: getConfigValue(key) } });
});

// PUT /settings/:key
configRouter.put('/settings/:key', async (c) => {
  const db = getDb();
  const key = c.req.param('key');
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body.value !== 'string') {
    return c.json({ ok: false, error: 'value string is required' }, 400);
  }
  const roleIdKey = roleNameKeyToIdKey(key);
  if (roleIdKey) body.value = body.value.trim();   // a name is stored as the rename door writes it
  if (roleIdKey && !body.value) return c.json({ ok: false, error: 'A name cannot be blank' }, 400);
  // An id key that names an existing agent stays: a new name renames that agent and keeps its id.
  if (Object.values(ROLE_NAME_TO_ID_KEY).includes(key)) {
    const held = db.prepare('SELECT id FROM agents WHERE id = ?').get(getConfigValue(key)) as { id: string } | undefined;
    if (held) return c.json({ ok: true, data: { key, value: held.id } });
  }

  if (CLOCK_TIME_SETTING_KEYS.includes(key)) {
    const badTime = refuseBadClockTime(body.value);
    if (badTime) return c.json({ ok: false, error: badTime }, 400);
  }

  // A channel safe-sender list is saved WHOLE, and it decides who the agent may auto-reply to. A save
  // must name the exact value it was built on (`base`: the stored string, or null when nothing was
  // saved). If the stored value has moved since (another tab, the agent adding a sender) or the
  // client never read it (a failed load looks blank), the save is refused and nothing is written.
  let approvedBefore: SafeSender[] = [];
  if ((await import('../../contacts/from-safe-senders.js')).configKeyToChannel(key)) {
    const stored = (db.prepare('SELECT value FROM config WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
    if (!('base' in body) || (body.base !== null && typeof body.base !== 'string')) {
      return c.json({ ok: false, error: 'This list could not be saved because the page did not say which saved list it was built on. Reload the page and try again.' }, 400);
    }
    if ((body.base || null) !== (stored || null)) {
      return c.json({ ok: false, error: 'This list changed since you loaded it, so it was not saved. Reload it and make your change again.' }, 409);
    }
    // Who the OWNER is changes only on purpose: a save that adds, moves or removes the starred entry must
    // say so (`ownerChange: true`). Deleting a row, or any other edit, never moves the star as a side effect.
    // Judged by the ONE reader every other part of the platform uses, on both sides - so a bare-address list,
    // or an unstarred list whose legacy default-sender key names an entry, has the owner it is read as having.
    const owners = (raw: string | null): string =>
      parseSafeSenders(raw).filter((e) => e.is_primary).map((e) => e.address.trim().toLowerCase()).sort().join('|');
    if (owners(body.value) !== owners(stored) && body.ownerChange !== true) {
      return c.json({ ok: false, error: 'This change would add, move or remove the owner entry. Change the owner on purpose (star the entry, or confirm removing it) and save again.' }, 409);
    }
    approvedBefore = parseSafeSenders(stored);
    body.value = savedList(body.value);
  }

  // The 64K main-model floor for a service agent's MAIN model, and the memory fit for every local-model
  // key. Refused before any write; re-saving the stored value never is.
  if (LOCAL_MODEL_SETTING_KEYS.includes(key)) {
    const agentKey = MAIN_MODEL_SETTING_KEYS.includes(key);   // judged against what its agent runs on, not the stored setting
    const current = agentKey
      ? ownModel(modelKeyAgentId(key) ?? '')
      : (db.prepare('SELECT value FROM config WHERE key = ?').get(key) as { value: string } | undefined)?.value;
    const refused = await (agentKey ? refuseAgentModel(body.value, current) : refuseUnfitLocalModel(body.value, current, 'job'));
    if (refused) return c.json({ ok: false, error: refused }, 400);
  }

  // `<role>_agent_name` is the display name for the primary / PM / trainer / healer / dreamer:
  // `config/platform.ts`'s getters read this key, not the `agents` row, and `substitutePlatformNames`
  // bakes it into the stored soul at seed time. So a rename goes through the one door that writes the
  // row, writes this key and re-fills the souls. The upsert below then writes the same trimmed name.
  if (roleIdKey) {
    const idRow = db.prepare('SELECT value FROM config WHERE key = ?').get(roleIdKey) as { value: string } | undefined;
    const targetId = idRow?.value;
    if (targetId && db.prepare('SELECT id FROM agents WHERE id = ?').get(targetId)) {
      const renameOutcome = renameAgent(targetId, body.value);
      // The rename door refuses a case-variant clash with another live agent. Short-circuit before the
      // generic upsert, so the config key does not move with the row.
      if (renameOutcome.refusal) return c.json({ ok: false, error: renameOutcome.refusal }, 400);
    }
  }

  // iMessage goes through the one channel switch: it writes the setting, starts or stops the bridge, and refuses
  // "on" with no owner.
  if (key === 'imessage_enabled') {
    const switched = await (await import('../../services/agent-controls.js')).setChannelEnabled('imessage', body.value === 'true');
    if (!switched.ok) return c.json({ ok: false, error: switched.message }, 400);
  } else {
    setConfigValue(key, body.value);
  }
  if (key === 'theme') broadcast({ type: 'theme:changed', theme: body.value });

  // Mirror channel safe-sender lists into the contacts store so a name the user
  // just trusted (a contact on the iMessage list) resolves when they later
  // ask to text that contact. The dashboard replaces the whole list on save;
  // the mirror is idempotent + additive (it never deletes contacts) and
  // best-effort (a contacts hiccup must not fail the setting write).
  try {
    const { configKeyToChannel, syncSafeSendersToContacts } = await import('../../contacts/from-safe-senders.js');
    const channel = configKeyToChannel(key);
    if (channel) {
      syncSafeSendersToContacts(channel, parseSafeSenders(body.value), null, approvedBefore);
    }
  } catch (err) {
    logger.warn('Failed to mirror safe senders to contacts', {
      key, error: err instanceof Error ? err.message : String(err),
    });
  }

  if (key === 'router.context_window') await (await import('../../agent/v2/honest-stop-lock.js')).noteModelsChanged();   // the router window changed; no-fit locks get another look

  const platformKeys = ['owner_name', 'primary_agent_id', 'primary_agent_name', 'pm_agent_id', 'pm_agent_name', 'trainer_agent_id', 'trainer_agent_name', 'setup_completed'];
  if (platformKeys.includes(key)) {
    const { clearPlatformConfigCache } = await import('../../config/platform.js');
    clearPlatformConfigCache();
  }

  // iMessage bridge holds approvedSenders in module-local state, populated
  // only at startIMBridge(). When the dashboard adds a new approved sender,
  // the DB row updates but the bridge keeps matching against the original
  // list, messages from the new sender arrive in Messages.app but never
  // reach the agent. Hot-reload the in-memory list on config save.
  if (key === 'imessage_approved_senders') {
    try {
      const { reloadApprovedSenders, isIMBridgeRunning } = await import('../../services/imessage-bridge.js');
      reloadApprovedSenders();
      // Switched on but not running: it was waiting for an owner, whom this list may name.
      const on = db.prepare("SELECT 1 FROM config WHERE key = 'imessage_enabled' AND value = 'true'").get();
      if (on && !isIMBridgeRunning()) await (await import('../../services/agent-controls.js')).setChannelEnabled('imessage', true);
    } catch (err) {
      logger.error('Failed to reload iMessage approved senders', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // A service agent's model setting moves that agent too, through the one model setter. An empty value
  // means "Auto" in Settings and moves no agent row, as the Healer and Dreamer doors already do.
  const roleAgent = body.value ? modelKeyAgentId(key) : null;
  if (roleAgent) await setAgentModel(roleAgent, body.value);

  return c.json({ ok: true, data: { key, value: body.value } });
});


// Read-only: every place the owner's data can leave this Mac right now.
configRouter.get('/data-exits', (c) => c.json({ ok: true, data: whereDataLeaves() }));

// GET /search: returns current search provider config
configRouter.get('/search', (c) => {
  const provider = getSearchProvider();
  const hasKey = !!getSearchApiKey();
  return c.json({ ok: true, data: { provider: provider ?? 'brave', hasKey } });
});

// PUT /search: save search provider and API key
configRouter.put('/search', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body.provider !== 'string' || typeof body.apiKey !== 'string') {
    return c.json({ ok: false, error: 'provider and apiKey are required' }, 400);
  }

  setSearchConfig(body.provider, body.apiKey);
  clearSecretsCache();
  logger.info('Search config updated', { provider: body.provider });
  return c.json({ ok: true, data: { provider: body.provider, hasKey: true } });
});

// POST /search/validate: test the search API key
configRouter.post('/search/validate', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body.apiKey !== 'string') {
    return c.json({ ok: false, error: 'apiKey is required' }, 400);
  }

  try {
    const response = await fetch('https://api.search.brave.com/res/v1/web/search?q=test&count=1', {
      headers: {
        'Accept': 'application/json',
        'X-Subscription-Token': body.apiKey,
      },
      signal: AbortSignal.timeout(10000),
    });

    if (response.ok) {
      return c.json({ ok: true, data: { valid: true } });
    }

    const errorText = await response.text().catch(() => '');
    logger.warn('Search key validation failed', { status: response.status, body: errorText.slice(0, 200) });
    if ([401, 403, 422].includes(response.status)) return c.json({ ok: false, error: 'That key did not work. Check it and try again.' }, 400);
    if (response.status === 429) return c.json({ ok: false, error: 'Brave is getting too many requests, so the key was not checked. Try again in a minute.' }, 400);
  } catch (err) {
    logger.error('Search key validation error', { error: err instanceof Error ? err.message : String(err) });
  }
  return c.json({ ok: false, error: 'Brave could not be reached. Try again.' }, 400);
});


// GET /api/config/agent-sdk/status: check if Claude CLI is installed and authenticated
configRouter.get('/agent-sdk/status', async (c) => {
  try {
    const { isClaudeCliInstalled, getClaudeCliVersion } = await import('../../providers/anthropic-sdk-auth.js');
    const cliInstalled = isClaudeCliInstalled();
    const version = cliInstalled ? getClaudeCliVersion() : null;

    return c.json({
      ok: true,
      data: {
        cliInstalled,
        version,
      },
    });
  } catch (err) {
    noteRouteFailure(c, logger, err);
    return c.json({ ok: true, data: { cliInstalled: false, version: null } });
  }
});

// POST /api/config/agent-sdk/verify: test auth by running a minimal query
configRouter.post('/agent-sdk/verify', async (c) => {
  try {
    const { checkSdkAuth } = await import('../../providers/anthropic-sdk-auth.js');
    const result = await checkSdkAuth();
    return c.json({ ok: true, data: result });
  } catch (err) {
    noteRouteFailure(c, logger, err);
    return c.json({ ok: true, data: { authenticated: false, error: err instanceof Error ? err.message : String(err) } });
  }
});

// The owner's cards: the dashboard asks on load and on every reconnect for the standing notices the one
// writer recorded (`healer/owner-notice-kinds.ts`). Dismissing stamps that notice, so it stays dismissed
// across reloads and restarts, and a NEW incident is a new card.

// GET /api/config/owner-notices: the owner cards still standing
configRouter.get('/owner-notices', (c) => c.json({ ok: true, data: servedOwnerNotices() }));

// POST /api/config/owner-notices/dismiss: { cardKey }, the card's X
configRouter.post('/owner-notices/dismiss', async (c) => {
  const body = await c.req.json().catch(() => null) as { cardKey?: unknown } | null;
  if (typeof body?.cardKey !== 'string') return c.json({ ok: false, error: 'cardKey is required' }, 400);
  const hit = ownerToldOf(body.cardKey);
  if (hit) dismissOwnerNotice(body.cardKey);
  return c.json({ ok: true, data: { dismissed: hit ? 1 : 0 } });
});

export { configRouter };
