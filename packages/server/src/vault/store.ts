// Vault store: CRUD for vault_entries, embeddings, dedup and semantic search.

import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/connection.js';
import { createLogger, readLogFiles } from '../logger.js';
import { embeddingModelKey } from '../memory/embedding-model.js';
import { searchWords } from '../memory/fts-query.js';
import { generateEmbedding, isEmbeddingBackendUnavailable, warnEmbeddingBackendAbsentOnce } from '../memory/embeddings.js';
import { capEntryContent } from './entry-limit.js';
import { PATTERNS, secretOf } from '../techniques/scrub.js';
export { capEntryContent, isOverEntryLimit, ownerEntryTooLongMessage, AGENT_ENTRY_CUT_NOTE } from './entry-limit.js';
import { getHouseholdAgentIds, isSystemServiceAgent, isPrimaryAgent, isDreamerAgent } from '../config/platform.js';
import { getAccessGrants } from '../agent/access/read.js';
import {
  scanVaultCandidates, fetchVaultRowsByIds, vaultLikeScan, vaultLikeScanSync,
  byBestSimilarity, bySearchRank, VAULT_CANDIDATE_ROWS, type VaultLikeScanQuery,
} from './bounded-reads.js';

const logger = createLogger('vault-store');

// agent_id for owner-authored entries (written via the dashboard vault API). They form an OWNER scope
// visible to every agent's recall; per-agent privacy scoping must never hide them.
export const OWNER_VAULT_AGENT_ID = 'manual';

// ── Household recall scope (the single choke point) ──
// Distilled memory is shared across the household: a MEMBER (an id in getHouseholdAgentIds(): the
// primaries and the Dreamer) recalls the full household set plus the owner, and so does a service agent. A helper
// or harness probe keeps [self, OWNER] unless the main agent granted it `household`; its id is in no member's scope.
// OWNER_VAULT_AGENT_ID is always included; writes keep their author id.
export function resolveRecallScope(callerAgentId: string): string[] {
  const ids = new Set<string>([callerAgentId, OWNER_VAULT_AGENT_ID]);
  try {
    const household = getHouseholdAgentIds();
    if (household.includes(callerAgentId)) {
      for (const id of household) ids.add(id);
    } else if (isSystemServiceAgent(callerAgentId) || getAccessGrants(callerAgentId).household === true) {
      // The service agents (PM, Healer, Trainer) and a helper holding the main agent's grant read the full household
      // scope. Read-only: vault_update / vault_forget stay author-gated at the tool layer, and none joins a member's scope.
      for (const id of household) ids.add(id);
    }
  } catch {
    /* config not ready: fall back to [self, OWNER] */
  }
  return [...ids];
}


export interface VaultEntry {
  id: string;
  agentId: string;
  agentName: string | null;
  type: string;
  content: string;
  context: string | null;
  confidence: number;
  isPermanent: boolean;
  tags: string[];
  isPinned: boolean;
  isObsolete: boolean;
  supersededBy: string | null;
  retrievalCount: number;
  lastRetrievedAt: string | null;
  sourceConversationId: string | null;
  source: string;
  /**
   * Compact JSON citation of the original source: { "kind": "url" | "file", "ref", "page"?, "section"? }.
   * NULL = none. Metadata only: not embedded, not counted against the vault_remember caps, not used in dedup.
   */
  citation: string | null;
  embedding: Buffer | null;
  embeddingModel: string | null;
  /** Namespace scope. NULL = personal vault; 'squad:<group_id>' = shared between that squad's members. */
  namespace: string | null;
  createdAt: string;
  updatedAt: string;
}

interface VaultEntryRow {
  id: string;
  agent_id: string;
  agent_name: string | null;
  type: string;
  content: string;
  context: string | null;
  confidence: number;
  is_permanent: number;
  tags: string;
  is_pinned: number;
  is_obsolete: number;
  superseded_by: string | null;
  retrieval_count: number;
  last_retrieved_at: string | null;
  source_conversation_id: string | null;
  source: string;
  citation: string | null;
  embedding: Buffer | null;
  embedding_model: string | null;
  namespace: string | null;
  created_at: string;
  updated_at: string;
}

function rowToEntry(row: VaultEntryRow): VaultEntry {
  let tags: string[] = [];
  try { tags = JSON.parse(row.tags); } catch { /* empty */ }
  return {
    id: row.id,
    agentId: row.agent_id,
    agentName: row.agent_name,
    type: row.type,
    content: row.content,
    context: row.context,
    confidence: row.confidence,
    isPermanent: row.is_permanent === 1,
    tags,
    isPinned: row.is_pinned === 1,
    isObsolete: row.is_obsolete === 1,
    supersededBy: row.superseded_by,
    retrievalCount: row.retrieval_count,
    lastRetrievedAt: row.last_retrieved_at,
    sourceConversationId: row.source_conversation_id,
    source: row.source,
    citation: row.citation ?? null,
    embedding: row.embedding,
    embeddingModel: row.embedding_model ?? null,
    namespace: row.namespace ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}


/** Parsed vault_entries.citation JSON: only `kind` and `ref` are guaranteed; page/section when named. */
export interface VaultCitation {
  kind: 'url' | 'file';
  ref: string;
  page?: number;
  section?: string;
}

/**
 * Renders a stored citation as a compact recall suffix, e.g. [source: report.pdf p.3]; '' when NULL or
 * unparseable. File paths collapse to the last segment (vault_get shows the full path); URLs stay as-is.
 */
export function formatCitationSuffix(citation: string | null | undefined): string {
  if (!citation) return '';
  let c: Partial<VaultCitation>;
  try { c = JSON.parse(citation) as Partial<VaultCitation>; } catch { return ''; }
  if (!c || typeof c.ref !== 'string' || c.ref.length === 0) return '';
  let ref = c.ref;
  if (c.kind === 'file') {
    const seg = ref.split(/[\\/]/).filter(Boolean).pop();
    if (seg) ref = seg;
  }
  let s = ref;
  if (typeof c.page === 'number' && Number.isFinite(c.page)) s += ` p.${c.page}`;
  if (typeof c.section === 'string' && c.section.trim().length > 0) s += ` (${c.section.trim()})`;
  return ` [source: ${s}]`;
}

// Cosine similarity lives in `vault/bounded-reads.ts`, beside the candidate scan that scores with it.


/** A memory holding a key is refused at every write door; keys belong in the encrypted credential store. */
export class CredentialContentError extends Error {}
// Deterministic, never a model.
export function refuseCredentialContent(content: string): void {
  // The one list, PATTERNS; a keep veto (secretOf null) is no match.
  const pattern = PATTERNS.find((p) => [...content.matchAll(p.regex)].some(
    (m) => secretOf(p, m[0], [...m.slice(1), m.index, m.input]) !== null,
  ));
  if (pattern) throw new CredentialContentError(
    `Refused: this content looks like it contains a credential (matched pattern: ${pattern.name}). ` +
    `Credentials, API keys, tokens, passwords, and other authentication material do NOT belong in the vault. ` +
    `Use credential_add(service_name, credentials, description) instead, values are encrypted at rest, never decay, ` +
    `never appear in vault_search or Dreamer summaries, and are read on-demand at API-call time via credential_get. ` +
    `If you are saving a NOTE about a credential (e.g. "user prefers OAuth over PATs for GitHub"), rephrase to remove the ` +
    `credential-shaped substring and try again. ` +
    `Do not report this as saved or stored; nothing was written.`,
  );
}

export async function createEntry(params: {
  agentId: string;
  agentName?: string;
  type: string;
  content: string;
  context?: string;
  confidence?: number;
  isPermanent?: boolean;
  tags?: string[];
  isPinned?: boolean;
  sourceConversationId?: string;
  source?: string;
  /** Pre-serialized citation JSON from the vault_remember tool layer, stored as-is; NULL = none. */
  citation?: string | null;
  /** NULL/undefined = personal vault; 'squad:<group_id>' = shared with that squad. */
  namespace?: string | null;
  /** The writer says this fact differs from a near-identical older one: keep both, never supersede. */
  distinct?: boolean;
}): Promise<VaultEntry & { replaced?: string }> {
  refuseCredentialContent(params.content);
  const db = getDb();
  const id = uuidv4();

  const content = capEntryContent(params.content);

  let embeddingBuf: Buffer | null = null;
  const embeddingModel = embeddingModelKey();   // read first: labels the model that makes this vector
  try {
    const embedding = await generateEmbedding(content);
    embeddingBuf = Buffer.from(embedding.buffer);
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    if (isEmbeddingBackendUnavailable(err)) warnEmbeddingBackendAbsentOnce({ error: m, site: 'vault.createEntry' });
    else logger.warn('Failed to generate embedding for vault entry', { error: m });
  }

  // Near-duplicates (>= 0.92 similarity) are either a re-save or a correction; a correction keeps the pin
  // and the permanent mark of the entry it replaces, and its matter.
  let corrected: VaultEntry | null = null;
  if (embeddingBuf) {
    const duplicate = await findSemanticDuplicate(embeddingBuf, 0.92, params.agentId, params.namespace ?? null);
    if (duplicate) {
      const norm = (s: string) =>
        s.replace(/^\[\d{4}-\d{2}-\d{2}\]\s*/, '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (norm(content) === norm(duplicate.content)) {
        logger.debug('Skipping duplicate vault entry', { existingId: duplicate.id, similarity: 'high' });
        // What this save asks for beyond the words (a pin, a permanent mark, a new tag) lands on the entry.
        const tags = [...new Set([...duplicate.tags, ...(params.tags ?? [])])];
        if (!params.isPinned && !params.isPermanent && tags.length === duplicate.tags.length) return duplicate;
        return updateEntry(duplicate.id, { tags, isPinned: params.isPinned || undefined, isPermanent: params.isPermanent || undefined }) ?? duplicate;
      }
      // The Dreamer reads old conversations: what it says never hides words the owner set.
      if (params.distinct || (duplicate.source === 'owner' && isDreamerAgent(params.agentId))) {
        logger.debug('Distinct fact kept beside its near-copy', { existingId: duplicate.id });
      } else {
      // Different substance at >= 0.92 is a correction of the same fact: the newer statement wins, and the
      // superseded entry stays recoverable via superseded_by.
      corrected = duplicate;
      logger.info('Superseding older vault entry', { oldId: duplicate.id, newId: id });
      }
    }
  }

  // A correction carries the matter of the entry it replaces, when the new tags name none of their own.
  const tags = [...(params.tags ?? [])];
  if (!tags.some((t) => /^matter:/i.test(t))) {
    tags.push(...(corrected?.tags ?? []).filter((t) => /^matter:/i.test(t)));
  }

  const insert = db.prepare(`
    INSERT INTO vault_entries (id, agent_id, agent_name, type, content, context, confidence, is_permanent, tags, is_pinned, source_conversation_id, source, citation, embedding, embedding_model, namespace, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
  `);
  // The old entry goes only together with the arrival of the new one.
  db.transaction(() => {
    if (corrected) db.prepare('UPDATE vault_entries SET is_obsolete = 1, superseded_by = ?, updated_at = datetime(\'now\') WHERE id = ?').run(id, corrected.id);
    insert.run(
      id,
      params.agentId,
      params.agentName ?? null,
      params.type,
      content,
      params.context ?? null,
      params.confidence ?? 1.0,
      params.isPermanent || corrected?.isPermanent ? 1 : 0,
      JSON.stringify(tags),
      params.isPinned || corrected?.isPinned ? 1 : 0,
      params.sourceConversationId ?? null,
      params.source ?? 'agent',
      params.citation ?? null,
      embeddingBuf,
      embeddingBuf ? embeddingModel : null,
      params.namespace ?? null,
    );
  })();

  logger.info('Vault entry created', { id, type: params.type, source: params.source ?? 'agent' });
  return { ...rowToEntry(db.prepare('SELECT * FROM vault_entries WHERE id = ?').get(id) as VaultEntryRow), replaced: corrected?.content };
}

export function getEntry(id: string): VaultEntry | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM vault_entries WHERE id = ?').get(id) as VaultEntryRow | undefined;
  return row ? rowToEntry(row) : null;
}

// The words a change replaces stay as a hidden memory pointing at the live one, the record a correction leaves.
function keepEarlierWords(id: string): void {
  getDb().prepare(`INSERT INTO vault_entries (id, agent_id, agent_name, type, content, context, confidence, is_permanent, tags, is_pinned, source_conversation_id, source, citation, embedding, embedding_model, namespace, created_at, updated_at, is_obsolete, superseded_by, retrieval_count, last_retrieved_at, last_decayed_at) SELECT ?, agent_id, agent_name, type, content, context, confidence, is_permanent, tags, 0, source_conversation_id, source, citation, NULL, NULL, namespace, created_at, datetime('now'), 1, ?, retrieval_count, last_retrieved_at, last_decayed_at FROM vault_entries WHERE id = ?`).run(uuidv4(), id, id);
}

export function updateEntry(id: string, updates: {
  content?: string;
  tags?: string[];
  isPinned?: boolean;
  isPermanent?: boolean;
  confidence?: number;
  source?: string;
}): VaultEntry | null {
  const db = getDb();
  const sets: string[] = ['updated_at = datetime(\'now\')'];
  const params: unknown[] = [];
  if (updates.content !== undefined) refuseCredentialContent(updates.content);
  if (updates.content !== undefined) updates = { ...updates, content: capEntryContent(updates.content) };

  if (updates.content !== undefined) {
    // New words drop the old words' vector; a failed re-embed leaves the row for the embedding refresh.
    sets.push('content = ?', 'embedding = NULL', 'embedding_model = NULL');
    params.push(updates.content);
  }
  if (updates.tags !== undefined) {
    sets.push('tags = ?');
    params.push(JSON.stringify(updates.tags));
  }
  if (updates.isPinned !== undefined) {
    sets.push('is_pinned = ?');
    params.push(updates.isPinned ? 1 : 0);
  }
  if (updates.isPermanent !== undefined) {
    sets.push('is_permanent = ?');
    params.push(updates.isPermanent ? 1 : 0);
  }
  if (updates.confidence !== undefined) {
    sets.push('confidence = ?');
    params.push(updates.confidence);
  }
  if (updates.source !== undefined) {
    sets.push('source = ?');
    params.push(updates.source);
  }

  params.push(id);
  db.transaction(() => {
    if (updates.content !== undefined && (db.prepare('SELECT content FROM vault_entries WHERE id = ?').get(id) as { content: string } | undefined)?.content !== updates.content) keepEarlierWords(id);
    db.prepare(`UPDATE vault_entries SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  })();

  if (updates.content !== undefined) embedInBackground(id, updates.content);
  if (updates.isPinned || updates.source === 'owner') recordVaultUse([id]);   // a pin, a keep or the owner's own words are a use: the nightly clean-up leaves it

  return getEntry(id);
}

/** Gives a memory its vector without making the caller wait; a failure leaves it for the next refresh. */
function embedInBackground(id: string, content: string): void {
  const model = embeddingModelKey();
  generateEmbedding(content).then(emb => {
    getDb().prepare('UPDATE vault_entries SET embedding = ?, embedding_model = ? WHERE id = ? AND content = ?').run(Buffer.from(emb.buffer), model, id, content);
  }).catch(() => { /* best effort */ });
}

const MARKED_OBSOLETE_LOG = 'Vault entry marked obsolete';

export function markObsolete(id: string, reason?: string): void {
  const db = getDb();
  db.prepare('UPDATE vault_entries SET is_obsolete = 1, updated_at = datetime(\'now\') WHERE id = ?').run(id);
  logger.info(MARKED_OBSOLETE_LOG, { id, reason });
}

/** A memory came up (recall rendered it or a search returned it): the fade rules read these two columns. */
export function recordVaultUse(ids: readonly string[]): void {
  if (ids.length === 0) return;
  getDb().prepare(
    `UPDATE vault_entries SET retrieval_count = retrieval_count + 1, last_retrieved_at = ? WHERE id IN (${ids.map(() => '?').join(', ')})`,
  ).run(sqlUtcStamp(new Date()), ...ids);
}

/**
 * A hidden memory made live again and counted as used once; null when it was not hidden. Earlier words of a live
 * memory swap places with its words, so the memory keeps its id and its newer words become the hidden copy.
 */
export function restoreEntry(id: string): VaultEntry | null {
  const db = getDb();
  const pair = db.prepare(
    `SELECT h.content AS hc, h.source AS hs, l.id AS lid FROM vault_entries h JOIN vault_entries l ON l.id = h.superseded_by AND l.is_obsolete = 0 WHERE h.id = ? AND h.is_obsolete = 1`,
  ).get(id) as { hc: string; hs: string; lid: string } | undefined;
  if (pair) {
    // updateEntry keeps the memory's newer words as its one hidden copy, so the row that carried the earlier words is deleted.
    db.transaction(() => {
      updateEntry(pair.lid, { content: pair.hc, source: pair.hs });
      db.prepare('UPDATE vault_entries SET superseded_by = ? WHERE superseded_by = ?').run(pair.lid, id);   // still older versions of it
      db.prepare('DELETE FROM vault_entries WHERE id = ?').run(id);
    })();
    id = pair.lid;
  } else if (db.prepare(
    `UPDATE vault_entries SET is_obsolete = 0, superseded_by = NULL, confidence = MAX(confidence, 0.5), updated_at = datetime('now') WHERE id = ? AND is_obsolete = 1`,
  ).run(id).changes === 0) return null;
  if (pair?.hs !== 'owner') recordVaultUse([id]);   // updateEntry counted the owner's own words already
  const entry = getEntry(id);
  // The swap path re-embeds inside updateEntry; only the plain path can still be without a vector here.
  if (entry && !pair && !db.prepare('SELECT 1 FROM vault_entries WHERE id = ? AND embedding IS NOT NULL').get(id)) embedInBackground(id, entry.content);
  return entry;
}

// The clean-up's hides since 2026-08-31 were blind to use: they come back once, counted as used once today.
// A correction, a stored vault_forget call, a logged Obsolete mark or a closed commitment stays hidden.
const CLEANUP_RESTORE_KEY = 'vault_cleanup_restore';

export function restoreCleanupHidesOnce(isClosedCommitment: (content: string) => boolean): void {
  const db = getDb();
  if (db.prepare('SELECT 1 FROM config WHERE key = ?').get(CLEANUP_RESTORE_KEY)) return;
  const forgets = db.prepare(`SELECT content FROM messages WHERE content LIKE '%"vault_forget"%'`).all() as Array<{ content: string }>;
  const marks = readLogFiles().flatMap((f) => f.split('\n')).filter((line) => line.includes(MARKED_OBSOLETE_LOG));
  const purposeful = [...forgets.map((r) => r.content), ...marks].join('\n');
  const hidden = db.prepare(
    `SELECT id, content FROM vault_entries WHERE is_obsolete = 1 AND superseded_by IS NULL AND updated_at >= '2026-08-31 00:00:00'`,
  ).all() as Array<{ id: string; content: string }>;
  const ids = hidden.filter((r) => !purposeful.includes(r.id) && !isClosedCommitment(r.content)).map((r) => r.id);
  db.transaction(() => {
    for (const id of ids) restoreEntry(id);
    db.prepare(`INSERT INTO config (key, value, updated_at) VALUES (?, ?, datetime('now'))`)
      .run(CLEANUP_RESTORE_KEY, JSON.stringify({ at: sqlUtcStamp(new Date()), restored: ids.length }));
  })();
  if (ids.length > 0) logger.info(`Brought back ${ids.length} memories the clean-up hid`);
}

export function deleteEntry(id: string): void {
  const db = getDb();
  // Its hidden earlier versions, at any depth, go with it, so deleted words never linger.
  db.prepare(`DELETE FROM vault_entries WHERE id IN (WITH RECURSIVE chain(id) AS (SELECT ? UNION SELECT v.id FROM vault_entries v JOIN chain ON v.superseded_by = chain.id) SELECT id FROM chain)`).run(id);
}

export interface ListEntriesOptions {
  type?: string;
  agentId?: string;
  tag?: string;
  pinned?: boolean;
  permanent?: boolean;
  /** Text an entry must hold; of a list, every one. */
  search?: string | string[];
  limit?: number;
  includeObsolete?: boolean;
  /** Only memories hidden within that many days, newest change first. */
  hiddenWithinDays?: number;
  /** Only memories the owner has not stood behind: source neither 'owner' nor 'manual'. */
  notFromOwner?: boolean;
  /**
   * Namespace filter. null/omitted = personal vault (`namespace IS NULL`); 'squad:<group_id>' = that
   * namespace. The scopes never overlap.
   */
  namespace?: string | null;
  /**
   * With agentId set, widen to the caller's recall scope (`resolveRecallScope`: the owner scope, plus the
   * household for members, the PM and the Healer). Agent recall passes true; the dashboard omits it.
   */
  includeOwnerScope?: boolean;
}

/** The listing's WHERE, split into SCOPE (always bounded) and MATCH (the LIKE, scanned separately). */
function buildListQuery(options?: ListEntriesOptions): VaultLikeScanQuery & { search: boolean; newestChangeFirst: boolean } {
  const conditions: string[] = [];
  const params: unknown[] = [];
  const match: string[] = [];
  const matchParams: unknown[] = [];

  if (options?.hiddenWithinDays !== undefined) {
    conditions.push(`is_obsolete = 1 AND updated_at >= datetime('now', ?)`);
    params.push(`-${options.hiddenWithinDays} days`);
  } else if (!options?.includeObsolete) {
    conditions.push('is_obsolete = 0');
  }
  if (options?.type) {
    conditions.push('type = ?');
    params.push(options.type);
  }
  if (options?.notFromOwner) {
    // The source alone says it; 'manual' marks the owner's own hand-written words.
    conditions.push(`source <> 'owner' AND source <> 'manual'`);
  }
  if (options?.agentId) {
    if (options.includeOwnerScope) {
      // Household recall scope; resolveRecallScope already appends OWNER.
      const scope = resolveRecallScope(options.agentId);
      conditions.push(`agent_id IN (${scope.map(() => '?').join(', ')})`);
      params.push(...scope);
    } else {
      // Strict single-agent equality (owner-facing dashboard listing): no recall expansion.
      conditions.push('agent_id = ?');
      params.push(options.agentId);
    }
  }
  if (options?.tag) {
    conditions.push('tags LIKE ?');
    params.push(`%"${options.tag}"%`);
  }
  if (options?.pinned) {
    conditions.push('is_pinned = 1');
  }
  if (options?.permanent) {
    conditions.push('is_permanent = 1');
  }
  for (const text of [options?.search ?? []].flat().filter(Boolean)) {
    match.push('content LIKE ?');
    matchParams.push(`%${text}%`);
  }
  // Default to the personal vault; squad namespaces are opt-in.
  if (options && Object.prototype.hasOwnProperty.call(options, 'namespace')) {
    if (options.namespace === null || options.namespace === undefined) {
      conditions.push('namespace IS NULL');
    } else {
      conditions.push('namespace = ?');
      params.push(options.namespace);
    }
  } else {
    conditions.push('namespace IS NULL');
  }

  return {
    scope: conditions, scopeParams: params, match, matchParams,
    limit: options?.limit ?? 100, search: match.length > 0,
    newestChangeFirst: options?.hiddenWithinDays !== undefined,
  };
}

/** The unfiltered listing: bounded by its own LIMIT, because no LIKE stands between it and its rows. */
function listUnmatched(q: VaultLikeScanQuery & { newestChangeFirst?: boolean }): VaultEntryRow[] {
  const db = getDb();
  const where = q.scope.length > 0 ? `WHERE ${q.scope.join(' AND ')}` : '';
  const order = q.newestChangeFirst ? 'updated_at DESC' : 'created_at DESC';
  return db.prepare(`SELECT * FROM vault_entries ${where} ORDER BY ${order} LIMIT ?`)
    .all(...q.scopeParams, q.limit) as VaultEntryRow[];
}

export function listEntries(options?: ListEntriesOptions): VaultEntry[] {
  const q = buildListQuery(options);
  // Only the search arm has a leading-wildcard LIKE; the unmatched arm's LIMIT bounds the answer, but its
  // `ORDER BY` still scans the scope (vault_entries has no index on either date column).
  const rows = q.search ? vaultLikeScanSync<VaultEntryRow>(q) : listUnmatched(q);
  return rows.map(rowToEntry);
}

/**
 * `listEntries`, through the reader pool, for vault_search exact mode, the recall lane's embed-outage
 * fallback (`memory/recall-lane.ts`) and `semanticSearch`'s embed-outage fallback.
 */
export async function listEntriesBounded(
  options?: ListEntriesOptions,
  signal?: AbortSignal,
): Promise<VaultEntry[]> {
  const q = buildListQuery(options);
  const rows = q.search ? await vaultLikeScan<VaultEntryRow>(q, signal) : listUnmatched(q);
  return rows.map(rowToEntry);
}


// ── Semantic Search ──

/**
 * The last semantic search's window, for `vault/tools.ts` to tell the agent about. `semanticSearch` returns
 * a bare array, so the window rides here: set on every semantic search and read right after by the same
 * caller. Not a cache and no user content: overwritten by the next search.
 */
let lastSemanticWindow: { truncated: boolean; oldestRidConsidered: number; cap: number } = {
  truncated: false, oldestRidConsidered: 0, cap: 0,
};

/** What the last `semanticSearch` on this process looked at. See `lastSemanticWindow`. */
export function lastSemanticSearchWindow(): { truncated: boolean; oldestRidConsidered: number; cap: number } {
  return lastSemanticWindow;
}

export async function semanticSearch(query: string, options?: {
  limit?: number;
  type?: string;
  minSimilarity?: number;
  // Reuse a pre-computed query embedding (auto-recall embeds the per-turn query once and shares it).
  queryEmbedding?: Float32Array;
  // Restrict to the personal scope (namespace IS NULL), matching exact mode; squad entries must not leak in.
  personalOnly?: boolean;
  // Scope to one agent's vault (plus owner and household, see resolveRecallScope). Omit only for owner-level
  // callers such as the dashboard API, never for agent recall.
  agentId?: string;
  // Aborting discards the in-flight candidate scan, which runs on the reader pool.
  signal?: AbortSignal;
  // Keeps only entries that also relate to this vector at least as closely as `line`.
  mustRelateTo?: { vector: Float32Array; line: number };
}): Promise<Array<VaultEntry & { similarity?: number }>> {
  const limit = options?.limit ?? 10;
  const minSim = options?.minSimilarity ?? 0.3;

  let queryEmbedding: Float32Array;
  if (options?.queryEmbedding) {
    queryEmbedding = options.queryEmbedding;
  } else {
    try {
      queryEmbedding = await generateEmbedding(query, { agentId: options?.agentId });
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      if (isEmbeddingBackendUnavailable(err)) warnEmbeddingBackendAbsentOnce({ error: m, site: 'vault.semanticSearch' });
      else logger.warn('Failed to generate query embedding, falling back to text search', { error: m });
      // No candidate window ran here, so do not leave the previous search's one standing.
      lastSemanticWindow = { truncated: false, oldestRidConsidered: 0, cap: 0 };
      // Without the question's vector no relatedness can be shown, so nothing is put forward.
      if (options?.mustRelateTo) return [];
      // Fallback: entries holding every word of the query (same recall scope and type), through the pooled door:
      // this runs on every vault_search while the embedding backend is down, never on the serving thread.
      const words = [...new Set(searchWords(query))];
      if (words.length === 0) return [];
      return listEntriesBounded(
        { search: words, type: options?.type, limit, agentId: options?.agentId, includeOwnerScope: true },
        options?.signal,
      );
    }
  }

  const conditions = ['is_obsolete = 0', 'embedding IS NOT NULL'];
  const params: unknown[] = [];

  if (options?.type) {
    conditions.push('type = ?');
    params.push(options.type);
  }
  if (options?.personalOnly) {
    conditions.push('namespace IS NULL');
  }
  if (options?.agentId) {
    // Household recall scope; the embed-fail fallback above applies the same scope.
    const scope = resolveRecallScope(options.agentId);
    conditions.push(`agent_id IN (${scope.map(() => '?').join(', ')})`);
    params.push(...scope);
  }

  // The candidate scan is bounded and off-thread (`bounded-reads.ts`); only the winners' bodies are fetched.
  const scan = await scanVaultCandidates({
    label: 'vault_semantic',
    queryEmbedding, conditions, params,
    agentId: options?.agentId, signal: options?.signal, mustRelateTo: options?.mustRelateTo,
    // The window is this scope's, not the table's: otherwise a table whose newest rowids belong to other
    // agents pushes the recency window above this caller's rows and the search finds nothing.
    scopeAgentIds: options?.agentId ? resolveRecallScope(options.agentId) : undefined,
  });

  lastSemanticWindow = {
    truncated: scan.truncated,
    oldestRidConsidered: scan.oldestRidConsidered,
    cap: VAULT_CANDIDATE_ROWS,
  };

  // Near-equal matches go to the newer entry (see `bySearchRank`), independent of the scan's direction.
  const winners = scan.scored
    .filter((c) => c.similarity >= minSim)
    .sort(bySearchRank)
    .slice(0, limit);
  if (winners.length === 0) return [];

  const rows = await fetchVaultRowsByIds<VaultEntryRow>({
    label: 'vault_semantic', ids: winners.map((w) => w.id), signal: options?.signal,
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const scored: Array<VaultEntry & { similarity: number }> = [];
  for (const w of winners) {
    const row = byId.get(w.id);
    // An entry deleted between the candidate pass and the body fetch is simply not a result.
    if (!row) continue;
    scored.push({ ...rowToEntry(row), similarity: w.similarity });
  }
  return scored;
}


// Dedupe and supersede are scoped to the SAME agent's vault, so one agent saving a near-identical
// statement can never mark another agent's entry obsolete.
async function findSemanticDuplicate(
  embeddingBuf: Buffer,
  threshold: number,
  agentId: string,
  namespace: string | null,
): Promise<VaultEntry | null> {
  const newEmb = new Float32Array(
    embeddingBuf.buffer,
    embeddingBuf.byteOffset,
    embeddingBuf.length / 4,
  );

  // A personal entry and a squad share are different memory spaces: each dedupes only within its own.
  const conditions = ['is_obsolete = 0', 'embedding IS NOT NULL', 'agent_id = ?'];
  const dedupParams: unknown[] = [agentId];
  if (namespace === null) {
    conditions.push('namespace IS NULL');
  } else {
    conditions.push('namespace = ?');
    dedupParams.push(namespace);
  }
  const scan = await scanVaultCandidates({
    label: 'vault_dedup',
    queryEmbedding: newEmb,
    conditions,
    params: dedupParams,
    agentId,
    // The window is the author's own: a global window above their newest row would make the duplicate
    // check see nothing and let duplicates accumulate.
    scopeAgentIds: [agentId],
  });

  // The closest hit is the one the caller SUPERSEDES, so an exact re-save finds itself; a tie goes to the oldest.
  const hit = scan.scored
    .filter((c) => c.similarity >= threshold)
    .sort(byBestSimilarity)[0];
  if (!hit) return null;

  const rows = await fetchVaultRowsByIds<VaultEntryRow>({ label: 'vault_dedup', ids: [hit.id] });
  return rows[0] ? rowToEntry(rows[0]) : null;
}

// Pre-save near-duplicate band check for the vault_remember TOOL path: reports the best hit in the
// low..high band (same topic, different words) so executeVaultRemember can bounce before saving and
// steer the model to vault_update. Personal-only (a squad share is another memory space). The main agent, which may
// change every entry, is told of any it recalls; others of their own. Returns null when the writer's own entry is
// in the upper band (createEntry supersedes it) and on an embed outage (fail open, never block a save).
export async function findNearDuplicateEntry(
  content: string,
  agentId: string,
  low = 0.78,
  high = 0.92,
): Promise<(VaultEntry & { similarity: number }) | null> {
  let newEmb: Float32Array;
  try {
    newEmb = await generateEmbedding(content);
  } catch {
    return null; // embed outage: fail open, do not block the save
  }

  const scope = isPrimaryAgent(agentId) ? resolveRecallScope(agentId) : [agentId];
  const scan = await scanVaultCandidates({
    label: 'vault_nearband',
    queryEmbedding: newEmb,
    conditions: ['is_obsolete = 0', 'embedding IS NOT NULL', `agent_id IN (${scope.map(() => '?').join(', ')})`, 'namespace IS NULL'],
    params: scope,
    agentId,
    scopeAgentIds: scope,
  });

  // The best is picked by `byBestSimilarity`, so a tie goes to the oldest entry.
  const hits = scan.scored.filter((c) => c.similarity >= low).sort(byBestSimilarity);
  if (hits.length === 0) return null;
  const rows = await fetchVaultRowsByIds<VaultEntryRow>({ label: 'vault_nearband', ids: hits.map((h) => h.id) });
  const byId = new Map(rows.map((r) => [r.id, r]));
  // The writer's own upper-band hit is a supersede-class duplicate, left to createEntry.
  if (hits.some((h) => h.similarity >= high && byId.get(h.id)?.agent_id === agentId)) return null;
  const best = byId.get(hits[0].id);
  return best ? { ...rowToEntry(best), similarity: hits[0].similarity } : null;
}

// Scoped by agent (plus owner and household) because pinned entries are injected into every assembled
// context and must not leak across agents.
export function getPinnedEntries(agentId?: string): VaultEntry[] {
  const db = getDb();
  let rows: VaultEntryRow[];
  if (agentId) {
    // Household recall scope (see resolveRecallScope).
    const scope = resolveRecallScope(agentId);
    const inList = scope.map(() => '?').join(', ');
    rows = db.prepare(
      `SELECT * FROM vault_entries WHERE is_pinned = 1 AND is_obsolete = 0 AND agent_id IN (${inList}) ORDER BY created_at DESC`
    ).all(...scope) as VaultEntryRow[];
  } else {
    rows = db.prepare(
      'SELECT * FROM vault_entries WHERE is_pinned = 1 AND is_obsolete = 0 ORDER BY created_at DESC'
    ).all() as VaultEntryRow[];
  }
  return rows.map(rowToEntry);
}

/**
 * Entries tagged 'session_context' are auto-injected at session start, in addition to pinned ones:
 * stable, small, always-loaded context. Scoped by agent (plus owner and household) like getPinnedEntries.
 */
export function getSessionContextEntries(agentId?: string): VaultEntry[] {
  const db = getDb();
  // Household recall scope (see resolveRecallScope).
  const scope = agentId ? resolveRecallScope(agentId) : [];
  const agentCond = agentId ? `AND agent_id IN (${scope.map(() => '?').join(', ')})` : '';
  const params: unknown[] = scope;
  const rows = db.prepare(
    `SELECT * FROM vault_entries
     WHERE is_obsolete = 0
       AND tags IS NOT NULL
       AND EXISTS (SELECT 1 FROM json_each(tags) WHERE value = 'session_context')
       ${agentCond}
     ORDER BY created_at DESC`
  ).all(...params) as VaultEntryRow[];
  return rows.map(rowToEntry);
}


// Renders a Date as the UTC text datetime('now') writes: 'YYYY-MM-DD HH:MM:SS'.
export function sqlUtcStamp(d: Date): string {
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

export function getVaultStats(): {
  totalEntries: number;
  byType: Record<string, number>;
  permanentCount: number;
  pinnedCount: number;
  avgConfidence: number;
  retrievedToday: number;
  unprocessedArchives: number;
  lastDreamAt: string | null;
} {
  const db = getDb();

  const total = (db.prepare('SELECT COUNT(*) as c FROM vault_entries WHERE is_obsolete = 0').get() as { c: number }).c;
  const typeRows = db.prepare(
    'SELECT type, COUNT(*) as c FROM vault_entries WHERE is_obsolete = 0 GROUP BY type'
  ).all() as Array<{ type: string; c: number }>;
  const byType: Record<string, number> = {};
  for (const row of typeRows) byType[row.type] = row.c;

  const permanentCount = (db.prepare('SELECT COUNT(*) as c FROM vault_entries WHERE is_permanent = 1 AND is_obsolete = 0').get() as { c: number }).c;
  const pinnedCount = (db.prepare('SELECT COUNT(*) as c FROM vault_entries WHERE is_pinned = 1 AND is_obsolete = 0').get() as { c: number }).c;
  const avgRow = db.prepare('SELECT AVG(confidence) as avg FROM vault_entries WHERE is_obsolete = 0').get() as { avg: number | null };
  const avgConfidence = avgRow.avg ?? 1.0;

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const retrievedToday = (db.prepare(
    'SELECT COUNT(*) as c FROM vault_entries WHERE last_retrieved_at >= ? AND is_obsolete = 0'
  ).get(sqlUtcStamp(todayStart)) as { c: number }).c;

  // Poisoned archives were tried and parked, not waiting: excluded so DREAM_BACKLOG stays honest.
  const unprocessedArchives = (db.prepare('SELECT COUNT(*) as c FROM vault_conversations WHERE is_processed = 0 AND poisoned = 0').get() as { c: number }).c;

  const lastDream = db.prepare('SELECT created_at FROM dream_reports ORDER BY created_at DESC LIMIT 1').get() as { created_at: string } | undefined;

  return {
    totalEntries: total,
    byType,
    permanentCount,
    pinnedCount,
    avgConfidence: Math.round(avgConfidence * 100) / 100,
    retrievedToday,
    unprocessedArchives,
    lastDreamAt: lastDream?.created_at ?? null,
  };
}
