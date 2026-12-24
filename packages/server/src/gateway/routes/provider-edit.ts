import { Hono } from 'hono';
import { getDb } from '../../db/connection.js';
import { setProviderCredential } from '../../config/loader.js';
import { clearClientCache } from '../../agent/model.js';
import { EditProviderSchema, ProviderPatienceSchema, ProviderPrefillThroughputSchema } from '../../config/schema.js';
import { createLogger } from '../../logger.js';
import { noteProviderSuccess } from '../../providers/billing-breaker.js';
import { rowToProvider } from './model-rows.js';

const logger = createLogger('config-routes');

export const providerEditRouter = new Hono();

// PATCH /providers/:id: edit a provider that already exists. Body: any of
// { name, baseUrl, behavesLike, credential }; ONLY what the body names is changed (an absent field
// is not a request).
//
// A re-POST over the existing id is a full replace of the identity fields and would clear a dialect
// declaration, patience pair or base URL by omission; this door cannot. It is one of the narrow doors
// (`host-ram`, `response-patience`, this) that each own their own properties; patience stays at its
// own door and the dashboard's one Save calls both.
//
// `type`, `id` and `authType` are refused by name: they identify what the provider IS (the id is the
// key `models.provider_id`, `~/.dojo/secrets.yaml` and every cache resolve through), so delete and
// re-add is the correct move and the message says so.
providerEditRouter.patch('/providers/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);

  const raw = (body ?? {}) as Record<string, unknown>;
  const identity = ['type', 'id', 'authType'].filter(k => k in raw);
  if (identity.length > 0) {
    return c.json({
      ok: false,
      error: `A provider's ${identity.join(', ')} cannot be edited, a provider that speaks a different API, or authenticates a different way, is a different provider. Delete this one and add it again. This door edits name, baseUrl, behavesLike and credential.`,
    }, 400);
  }

  // The patience pair has its own door. Named here rather than left to `.strict()`, whose
  // "Unrecognized key(s)" does not tell a caller where the right door is.
  const patience = ['firstChunkTimeoutMs', 'streamIdleTimeoutMs'].filter(k => k in raw);
  if (patience.length > 0) {
    return c.json({
      ok: false,
      error: `${patience.join(' and ')} belong to PATCH /providers/:id/response-patience, which is where this provider's streaming bounds are set`,
    }, 400);
  }

  // Same reasoning: `prefillTokensPerSec` has its own narrow PATCH.
  if ('prefillTokensPerSec' in raw) {
    return c.json({
      ok: false,
      error: 'prefillTokensPerSec belongs to PATCH /providers/:id/prefill-throughput, which is where this provider\'s declared prefill speed is set',
    }, 400);
  }

  const parsed = EditProviderSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: parsed.error.issues.map(i => i.message).join(', ') }, 400);
  }

  // The engine's own sentinel: `GET /providers` filters it out of the list, but nothing refused it at
  // a write door, and this door rewrites identity with the router's 'auto' pointer hanging off that row.
  if (id === '__system__') {
    return c.json({ ok: false, error: 'The System provider is part of the engine and cannot be edited' }, 400);
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ ok: false, error: 'Provider not found' }, 404);

  const { name, baseUrl, behavesLike, credential } = parsed.data;
  // A blank key is an untouched password field, not an erasure.
  const rotatedCredential = credential?.trim() ? credential.trim() : null;

  const nextName = name === undefined ? existing.name : name;
  const nextBaseUrl = baseUrl === undefined ? existing.base_url ?? null : baseUrl;
  const nextBehavesLike = behavesLike === undefined ? existing.behaves_like ?? null : behavesLike;

  // `is_validated` is a claim about a CONNECTION: this base URL, with this key, answered. A
  // rename does not touch that, and neither does declaring a dialect (nothing in the validate
  // route reads `behaves_like`). Resetting on those would teach the owner to ignore the badge.
  const baseUrlChanged = nextBaseUrl !== (existing.base_url ?? null);
  const connectionChanged = baseUrlChanged || rotatedCredential !== null;

  if (rotatedCredential) {
    logger.info('Rotating provider credential', {
      providerId: id,
      credentialLength: rotatedCredential.length, // never log secret bytes
    });
    // The existing store, and the provider's OWN auth type picks the slot, so an OAuth
    // provider's token does not land in the api_key field and read back as the wrong kind.
    setProviderCredential(id, rotatedCredential, existing.auth_type === 'oauth' ? 'oauth' : 'api_key');
  }

  db.prepare(`
    UPDATE providers SET name = ?, base_url = ?, behaves_like = ?,
      is_validated = ?, validated_at = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(
    nextName, nextBaseUrl, nextBehavesLike,
    connectionChanged ? 0 : existing.is_validated,
    connectionChanged ? null : existing.validated_at,
    id,
  );

  // The stale client: `getOpenAIClient` caches on `${providerId}:${baseUrl}` and closes over the
  // credential it read at build time, and `setProviderCredential` records its own mtime so the loader's
  // changed-file invalidation (config/loader.ts) does not fire for our own write. Without this line a
  // rotated key leaves the cache key unchanged and every later call sends the replaced key.
  // Test: `agent/__tests__/an-edited-provider-is-the-one-that-gets-called.test.ts`.
  if (connectionChanged) {
    clearClientCache(id);
    noteProviderSuccess(id);   // a stopped provider is tried again on its new connection
  }

  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Record<string, unknown>;
  logger.info('Provider edited', {
    providerId: id,
    changed: Object.keys(parsed.data).filter(k => k !== 'credential'),
    credentialRotated: rotatedCredential !== null,
    connectionChanged,
  });

  // `revalidationRequired` is the caller's cue to run `POST /providers/:id/validate`. Kept as two calls
  // rather than validating here: a DB write door that makes a network call to a possibly unreachable
  // local box would hold the user's Save hostage until that box times out.
  return c.json({ ok: true, data: rowToProvider(row), revalidationRequired: connectionChanged });
});

// PATCH /providers/:id/host-ram: set or clear the manually-entered RAM
// (in GB) for a remote Ollama provider. Body: { ramGb: number | null }.
// On success, every model belonging to this provider is re-run through
// the num_ctx calculator so the Settings UI sees fresh recommendations
// immediately after the user enters a RAM value. Only meaningful for
// provider type 'ollama', the server accepts and stores the value for
// any provider type but the calculator only reads it from Ollama rows.
providerEditRouter.patch('/providers/:id/host-ram', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  if (!body || !('ramGb' in body)) {
    return c.json({ ok: false, error: 'Request body must include a `ramGb` field (number or null)' }, 400);
  }

  const ramGb = body.ramGb;
  if (ramGb !== null) {
    if (typeof ramGb !== 'number' || !Number.isInteger(ramGb)) {
      return c.json({ ok: false, error: '`ramGb` must be an integer (in GB) or null' }, 400);
    }
    if (ramGb < 1 || ramGb > 2048) {
      return c.json({ ok: false, error: '`ramGb` must be between 1 and 2048' }, 400);
    }
  }

  const db = getDb();
  const existing = db.prepare('SELECT id FROM providers WHERE id = ?').get(id);
  if (!existing) return c.json({ ok: false, error: 'Provider not found' }, 404);

  db.prepare("UPDATE providers SET host_ram_gb = ?, updated_at = datetime('now') WHERE id = ?")
    .run(ramGb, id);

  // Recompute num_ctx for every model belonging to this provider so the
  // dashboard reflects the new RAM immediately.
  let recomputeSummary: { probed: number; populated: number } = { probed: 0, populated: 0 };
  try {
    const { recomputeAllModelsForProvider } = await import('../../services/num-ctx-calculator.js');
    recomputeSummary = await recomputeAllModelsForProvider(id);
  } catch (err) {
    logger.warn('host-ram update: recompute failed', {
      providerId: id,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Record<string, unknown>;
  logger.info('Provider host_ram_gb updated', { providerId: id, ramGb, recomputeSummary });
  return c.json({ ok: true, data: rowToProvider(row), recomputed: recomputeSummary });
});

// PATCH /providers/:id/response-patience: set or clear how long this provider's streaming
// calls may wait, in milliseconds. Body: { firstChunkTimeoutMs?: number | null,
// streamIdleTimeoutMs?: number | null }. Null on a field means "use the standard bound".
//
// Its own narrow door, not a re-POST, because `POST /providers` over an existing id full-replaces the
// identity fields and a timeout edit must not rewrite a base URL. It changes these two columns only.
providerEditRouter.patch('/providers/:id/response-patience', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = ProviderPatienceSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: parsed.error.issues.map(i => i.message).join(', ') }, 400);
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ ok: false, error: 'Provider not found' }, 404);

  // A field the body did not name keeps its stored value; a field named as null is cleared.
  // Those are different requests and the schema's `.optional().nullable()` is what keeps them
  // distinguishable, collapsing them would make "set the first bound" silently clear the
  // second.
  const nextFirst = parsed.data.firstChunkTimeoutMs === undefined
    ? existing.first_chunk_timeout_ms ?? null
    : parsed.data.firstChunkTimeoutMs;
  const nextIdle = parsed.data.streamIdleTimeoutMs === undefined
    ? existing.stream_idle_timeout_ms ?? null
    : parsed.data.streamIdleTimeoutMs;

  db.prepare("UPDATE providers SET first_chunk_timeout_ms = ?, stream_idle_timeout_ms = ?, updated_at = datetime('now') WHERE id = ?")
    .run(nextFirst, nextIdle, id);

  // The HTTP client's own clock derives from these columns (a declaration past the standing 300 s gets
  // an undici dispatcher built to carry it), so a cached client would keep the old patience until a
  // restart. Invalidate it, as the edit door does for a rotated credential.
  clearClientCache(id);

  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Record<string, unknown>;
  logger.info('Provider response patience updated', {
    providerId: id, firstChunkTimeoutMs: nextFirst, streamIdleTimeoutMs: nextIdle,
  });
  return c.json({ ok: true, data: rowToProvider(row) });
});

// PATCH /providers/:id/prefill-throughput: set or clear how many tokens per second this provider's
// owner says it chews through a prompt at. Body: { prefillTokensPerSec: number | null }. Null clears
// it to "undeclared", which turns `resolveDoomCeiling` (and the pre-dial gate it feeds) off for this
// provider.
//
// Same narrow-door shape as the patience door; it changes this one column only.
providerEditRouter.patch('/providers/:id/prefill-throughput', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = ProviderPrefillThroughputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: parsed.error.issues.map(i => i.message).join(', ') }, 400);
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ ok: false, error: 'Provider not found' }, 404);

  // Undefined never reaches here (the schema's `.refine()` requires the field); the ternary matches
  // the patience door so both handlers read as one idiom.
  const nextThroughput = parsed.data.prefillTokensPerSec === undefined
    ? existing.prefill_tokens_per_sec ?? null
    : parsed.data.prefillTokensPerSec;

  db.prepare("UPDATE providers SET prefill_tokens_per_sec = ?, updated_at = datetime('now') WHERE id = ?")
    .run(nextThroughput, id);

  // No client cache to invalidate here, unlike the patience door: this column never shapes an HTTP
  // client. It is read fresh off the row at the one place that checks it (`agent/model.ts`'s pre-dial
  // gate, via `resolveDoomCeiling`), so an edit takes effect on the provider's very next call.
  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Record<string, unknown>;
  logger.info('Provider prefill throughput updated', { providerId: id, prefillTokensPerSec: nextThroughput });
  return c.json({ ok: true, data: rowToProvider(row) });
});
