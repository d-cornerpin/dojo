// Vault tools: vault_remember, vault_search, vault_update, vault_get, vault_forget.

import { getDb } from '../db/connection.js';
import { TECHNIQUE_FRESH_SENTINEL } from '@dojo/shared';
import { createLogger } from '../logger.js';
import { isPrimaryAgent, isDreamerAgent } from '../config/platform.js';
import { createEntry, recordVaultUse, semanticSearch, findNearDuplicateEntry, markObsolete, getEntry, updateEntry, isOverEntryLimit, AGENT_ENTRY_CUT_NOTE, listEntriesBounded, lastSemanticSearchWindow, formatCitationSuffix, resolveRecallScope, OWNER_VAULT_AGENT_ID, refuseCredentialContent, CredentialContentError, type VaultEntry } from './store.js';
import { searchUnfiledArchives, UNFILED_ARCHIVE_LABEL, type UnfiledArchiveSnippet } from './retrieval.js';
import { recordedInstant, renderInstant, renderLocalDay } from '../memory/message-stamp.js';
import { isObligationNote, obligationTags } from '../work/obligation-memory.js';
import { ownerWroteWords } from '../tracker/owner-words.js';
import { entrySourceFor, formatSourceNote, isStandingInstruction } from './entry-source.js';

/** The kinds a saved fact may have. The agent tool and the dashboard check against this one list. */
export const VAULT_ENTRY_TYPES: readonly string[] = ['fact', 'preference', 'decision', 'procedure', 'relationship', 'event', 'note'];

const logger = createLogger('vault-tools');

// ── vault_remember ──
// Entries should be SUMMARIES with a reason to exist: the engine strips filler, then bounces over-length,
// prose-shaped and near-duplicate entries with a corrective error.

// Narrative filler phrases the engine strips silently; only unambiguous patterns.
const BLOAT_STRIP_PATTERNS: Array<{ re: RegExp; replacement: string }> = [
  { re: /\b[Tt]he user (?:mentioned|said|noted|stated|indicated|told (?:me|us)|expressed) (?:that )?/g, replacement: '' },
  { re: /\b[Ii]t was (?:determined|noted|observed|found|decided|established|confirmed) that\s+/g, replacement: '' },
  { re: /\b(?:[Ll]ooking back|[Gg]oing forward|[Mm]oving forward|[Ii]n summary|[Tt]o summarize)[,:]\s+/g, replacement: '' },
  { re: /[ \t]{2,}/g, replacement: ' ' },
  { re: /\n{3,}/g, replacement: '\n\n' },
];

function stripBloatPhrases(content: string, selfName: string | null): { stripped: string; charsRemoved: number } {
  const before = content;
  let after = content;
  // "The user told <own name>" is filler too; the name comes from the DB so none is in the patterns above.
  // It runs first so the last two patterns collapse the whitespace it leaves.
  if (selfName && /^[A-Za-z][A-Za-z0-9 _-]*$/.test(selfName)) {
    const esc = selfName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    after = after.replace(new RegExp(`\\b[Tt]he user told ${esc} (?:that )?`, 'gi'), '');
  }
  for (const { re, replacement } of BLOAT_STRIP_PATTERNS) {
    after = after.replace(re, replacement);
  }
  after = after.trim();
  return { stripped: after, charsRemoved: before.length - after.length };
}

// Per-type length caps from the Dreamer's SOUL (keep its wording in sync). Enforced only on the
// vault_remember tool path (executeVaultRemember), which returns a corrective error; direct writers are
// not gated. Measured on content only: the date prefix is added after this gate.
const VAULT_ENTRY_CHAR_CAPS: Record<string, number> = {
  fact: 150,
  preference: 150,
  note: 150,
  relationship: 150,
  decision: 250,
  event: 250,
  procedure: 250,
};
const DEFAULT_ENTRY_CHAR_CAP = 150;

// Sentence terminators: a '.', '!' or '?' followed by whitespace or end of string.
function countSentenceTerminators(content: string): number {
  return (content.match(/[.!?](?:\s|$)/g) ?? []).length;
}

// Prose-shape bounce: only when the entry is over half its type cap AND has 3+ sentence terminators. No
// subject-verb heuristic: it false-positives on telegraphic lines that begin with a pronoun.
function isProseShaped(content: string, cap: number, terminators: number): boolean {
  if (content.length <= cap / 2) return false;
  return terminators >= 3;
}

// The compression contract, one place for vault_remember and vault_update: the per-type cap and the
// prose-shape bounce. Returns the refusal text, or null when the content fits.
function compressionRefusal(type: string, content: string, tool: 'vault_remember' | 'vault_update'): string | null {
  const cap = VAULT_ENTRY_CHAR_CAPS[type] ?? DEFAULT_ENTRY_CHAR_CAP;
  const retry = tool === 'vault_remember'
    ? 'then call vault_remember again. (If the person you are talking to told you to remember something word-for-word, pass verbatim: true to save it exactly.) Do not report this as saved or stored; nothing was written.'
    : 'then call vault_update again. Do not report this as changed; nothing was written.';
  if (content.length > cap) {
    return (
      `Too long for a [${type}] vault entry: ${content.length} chars, cap is ${cap}. ` +
      `Vault entries are compressed shorthand, not prose. Rewrite it shorter: lead with the noun, ` +
      `cut filler words, keep only the durable fact (example shape: "Tunnel: Cloudflare named. Reason: self-hosted integration."), ` +
      retry
    );
  }
  const terminators = countSentenceTerminators(content);
  if (isProseShaped(content, cap, terminators)) {
    return (
      `Reads like narrative prose for a [${type}] vault entry (${terminators} sentences). ` +
      `Vault entries are one telegraphic line, not a story. Rewrite it as a single compressed line: lead with the noun, ` +
      `drop the "the user/we/I did X" framing, keep only the durable fact under ${cap} chars, ` +
      retry
    );
  }
  return null;
}

// Builds the citation JSON from flat params (source_ref, optional source_page/source_section): the floor
// model fills flat strings far more reliably than a nested object. `kind` is derived here; null without
// source_ref.
function buildCitationJson(args: Record<string, unknown>): string | null {
  const rawRef = typeof args.source_ref === 'string' ? args.source_ref.trim() : '';
  if (!rawRef) return null;
  const kind: 'url' | 'file' = /^https?:\/\//i.test(rawRef) ? 'url' : 'file';
  const citation: { kind: 'url' | 'file'; ref: string; page?: number; section?: string } = { kind, ref: rawRef };
  // Floor models sometimes send numbers as strings; coerce defensively.
  let page: number | undefined;
  if (typeof args.source_page === 'number') page = args.source_page;
  else if (typeof args.source_page === 'string' && args.source_page.trim() !== '') {
    const n = Number(args.source_page);
    if (Number.isFinite(n)) page = n;
  }
  if (page !== undefined && Number.isFinite(page)) citation.page = Math.trunc(page);
  const section = typeof args.source_section === 'string' ? args.source_section.trim() : '';
  if (section) citation.section = section;
  return JSON.stringify(citation);
}

// The matter names to show back on a save under a new name: at most three sharing a whole word with it, most
// shared first. A read that throws answers none, so a failed look never loses the memory.
function nearMatterNames(agentId: string, matter: string): string[] {
  const words = new Set(matter.split(' '));
  const db = getDb();
  try {
    const held = db.prepare(
      'SELECT 1 FROM vault_entries WHERE agent_id = ? AND is_obsolete = 0 AND tags LIKE ? LIMIT 1',
    ).get(agentId, `%"matter:${matter}"%`);
    if (held) return [];
    const rows = db.prepare(
      `SELECT DISTINCT j.value AS tag FROM vault_entries v, json_each(v.tags) j
       WHERE v.agent_id = ? AND v.is_obsolete = 0 AND json_valid(v.tags) AND j.value LIKE 'matter:%' LIMIT 200`,
    ).all(agentId) as Array<{ tag: string }>;
    return rows
      .map((r) => r.tag.slice('matter:'.length))
      .map((name) => ({ name, shared: name.split(' ').filter((w) => words.has(w)).length }))
      .filter((r) => r.shared > 0)
      .sort((a, b) => b.shared - a.shared || a.name.localeCompare(b.name))
      .slice(0, 3)
      .map((r) => r.name);
  } catch {
    return [];
  }
}

export async function executeVaultRemember(
  agentId: string,
  args: Record<string, unknown>,
): Promise<string> {
  let content = args.content as string;
  const type = args.type as string;
  const matter = typeof args.matter === 'string'
    ? args.matter.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 60)
    : '';
  // The matter is written one way only: a `matter:` tag handed in by hand gives way to this one.
  const tags = ((args.tags as string[]) ?? []).filter((t) => !/^matter:/i.test(t));
  if (matter) tags.push(`matter:${matter}`);
  const pin = (args.pin as boolean) ?? false;
  const verbatim = (args.verbatim as boolean) ?? false;
  // After a near-duplicate bounce the model sets this to assert the fact is different, overriding the bounce.
  const distinct = (args.distinct as boolean) ?? false;

  if (!content) return 'Error: content is required.';
  if (!type) return 'Error: type is required (fact, preference, decision, procedure, relationship, event, or note).';

  if (!VAULT_ENTRY_TYPES.includes(type)) {
    return `Error: type must be one of: ${VAULT_ENTRY_TYPES.join(', ')}`;
  }

  // Refuse technique text: techniques mutate on disk and prior reads are stubbed after one turn, so a vaulted
  // copy would freeze a stale version. Detected by the sentinel every technique result carries.
  if (content.includes(TECHNIQUE_FRESH_SENTINEL)) {
    return (
      `Refused: this content looks like it came from a technique_read / use_technique ` +
      `response (contains the fresh-read sentinel). Techniques mutate on disk and the ` +
      `engine stubs prior reads after 1 turn so agents always work from the current ` +
      `version. Vaulting technique text would re-introduce the staleness this is ` +
      `built to prevent. If you need to remember something ABOUT applying the ` +
      `technique (a decision, a parameter you chose, a result), vault that, not the ` +
      `technique body. Re-call technique_read whenever you need the steps again. ` +
      `Do not report this as saved or stored; nothing was written.`
    );
  }

  try { refuseCredentialContent(content); } catch (err) { return (err as Error).message; }   // before any model reads it

  // Refuse obligations: a promise is kept or dropped, and `work(kind='commitment')` is the ledger that knows.
  // Frozen in the vault it would be recalled as still owed, and recall keeps it alive (hygiene arms are keyed
  // on retrieval_count = 0). A commitment's join token is one by name; any other note is judged by `isObligationNote`.
  if (obligationTags(content).length > 0 || await isObligationNote(agentId, content)) {
    return (
      `Refused: this reads as an OBLIGATION rather than a memory. ` +
      `A promise changes state (it gets kept or dropped) and the vault has no way to find out: ` +
      `it does not age, it never enters your OPEN WORK block, and nothing will ever surface it as ` +
      `still owed. Worse, recall keeps it alive: vault hygiene only expires entries nobody reads. ` +
      `Record it as work instead: work_open(kind="commitment", description="...") puts it in your ` +
      `OPEN WORK block until you close it with work_close_request. ` +
      `If you meant to save a FACT about the situation ("the contractor's address is still unknown"), rephrase ` +
      `it as the fact and try again. ` +
      `Do not report this as saved or stored; nothing was written.`
    );
  }

  // Verbatim mode keeps the user's exact words: no bloat-strip, no date prefix, no compression.
  let charsRemoved = 0;
  // Classify standing instructions on the content AS WRITTEN: "Going forward," is both a trigger phrase and a
  // scaffolding phrase the strip removes.
  const standingAsWritten = isStandingInstruction(content);
  if (!verbatim && !standingAsWritten) {
    // Strip narrative cruft before measuring length, so this runs before the cap gate below.
    const selfRow = getDb().prepare('SELECT name FROM agents WHERE id = ?').get(agentId) as { name?: string } | undefined;
    const result = stripBloatPhrases(content, selfRow?.name ?? null);
    content = result.stripped;
    charsRemoved = result.charsRemoved;
  }

  // Compression contract on the tool path: per-type caps and a prose-shape bounce. Exempt: verbatim and
  // standing instructions.
  const exemptFromCompression = verbatim || standingAsWritten;
  if (!exemptFromCompression) {
    const refusal = compressionRefusal(type, content, 'vault_remember');
    if (refusal) return refusal;
  }

  // Prepend today's date unless present (non-verbatim only), after the cap gate so it is never counted.
  if (!verbatim && !/^\[?\d{4}-\d{2}/.test(content)) {
    content = `[${renderLocalDay(Date.now())}] ${content}`;
  }

  // Source citation, built from content-free params so it never affects the cap gate above.
  const citation = buildCitationJson(args);

  // Pre-save near-duplicate bounce: refuse before createEntry, name the existing entry, and steer to
  // vault_update (or distinct: true). Same exemptions as the compression gate. Direct createEntry callers
  // (Dreamer, extraction) never bounce, and the >= 0.92 auto-supersede inside createEntry is separate.
  if (!exemptFromCompression && !distinct) {
    const near = await findNearDuplicateEntry(content, agentId);
    if (near) {
      return (
        `Near-duplicate: a similar [${near.type}] entry already exists, ` +
        `"${near.content.slice(0, 120)}${near.content.length > 120 ? '…' : ''}" ` +
        `(id ${near.id}, similarity ${near.similarity.toFixed(2)}). Nothing was saved. ` +
        `If your new fact CORRECTS or REPLACES that entry, call ` +
        `vault_update(entry_id="${near.id}", new_content=…, reason=…). ` +
        `If it is a genuinely DIFFERENT fact that only sounds similar, re-call ` +
        `vault_remember with distinct: true. ` +
        `Do not report this as saved or stored; nothing was written.`
      );
    }
  }

  // Words saved as the owner's exact ones must stand in a message of theirs; otherwise the save is an ordinary memory.
  const asked = entrySourceFor(agentId, { verbatim });
  const notTheirs = asked === 'owner' && !ownerWroteWords(agentId, content);
  const source = notTheirs ? entrySourceFor(agentId, { verbatim: false }) : asked;
  const permanent = (args.permanent as boolean | undefined) ?? (pin && verbatim && !notTheirs);

  const db = getDb();
  const agent = db.prepare('SELECT name FROM agents WHERE id = ?').get(agentId) as { name: string } | undefined;
  // Read before the save: the new entry's own tag is then not among the names shown back.
  const nearNames = matter ? nearMatterNames(agentId, matter) : [];

  try {
    const cutNote = isOverEntryLimit(content) ? `\n${AGENT_ENTRY_CUT_NOTE}` : '';
    const entry = await createEntry({
      agentId,
      agentName: agent?.name,
      type,
      content,
      tags,
      isPinned: pin,
      isPermanent: permanent,
      source,
      citation,
      distinct,
    });

    const flags: string[] = [];
    if (entry.isPinned) flags.push('pinned');
    if (entry.isPermanent) flags.push('permanent');
    const flagStr = flags.length > 0 ? ` (${flags.join(', ')})` : '';


    const compressionNote = charsRemoved > 0
      ? `\n(Engine stripped ${charsRemoved} chars of narrative filler before saving.)`
      : '';

    const ownWordsNote = notTheirs
      ? `\nThese words are in none of the owner's recent messages to you, so this is saved as an ordinary memory, not as the owner's exact words. To keep theirs, copy them from their message and save again with verbatim: true.${pin && args.permanent == null ? ' It is not permanent; pass permanent: true if it must never fade.' : ''}`
      : '';

    // Echo the captured source so the agent can confirm it stuck.
    const citationSuffix = formatCitationSuffix(entry.citation);

    const replacedNote = entry.replaced
      ? `\nThis replaced a near-identical memory, now hidden: "${entry.replaced}". If both are true, save THOSE words again with distinct: true.`
      : '';

    // A new matter name shows the names that already exist, so the next save keeps one spelling.
    const matterNote = nearNames.length > 0
      ? `\nSaved under the matter "${matter}". These matter names exist already: ${nearNames.join(', ')}. If it belongs to one of them, use that name next time.`
      : '';

    return `Remembered [${type}]${flagStr}: "${entry.content.slice(0, 120)}${entry.content.length > 120 ? '…' : ''}"${citationSuffix}\nEntry ID: ${entry.id}${compressionNote}${cutNote}${replacedNote}${ownWordsNote}${matterNote}`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('vault_remember failed', { error: msg }, agentId);
    return `Error saving to vault: ${msg}`;
  }
}


// Formats snippets from the just-archived, unfiled session for a vault_search result, under the same label as
// context injection. No entry IDs: there is nothing to vault_get yet.
function formatUnfiledBridgeForSearch(snippets: UnfiledArchiveSnippet[]): string {
  const lines = snippets.map((s, i) => `${i + 1}. ${recordedInstant(s.latestAt)} ${s.text}`);
  return `${UNFILED_ARCHIVE_LABEL}\n\n${lines.join('\n\n')}`;
}

export async function executeVaultSearch(
  agentId: string,
  args: Record<string, unknown>,
): Promise<string> {
  const query = args.query as string;
  const type = args.type as string | undefined;
  const limit = (args.limit as number) ?? 5;

  if (!query) return 'Error: query is required.';

  try {
    const SNIPPET_CHARS = 200;
    // One search, both legs at once: the pooled LIKE walk finds entries by their exact letters (a code,
    // a number, a name) and the embedding scan finds them by meaning. A query for either is answered by
    // both, so the model never has to guess which leg its words need.
    const [letterRows, meaningRows] = await Promise.all([
      // The letters arrive newest-first, not best-first, so they take half the budget, not all of it.
      listEntriesBounded({ search: query, type, limit: Math.ceil(limit / 2), agentId, includeOwnerScope: true }),
      // personalOnly keeps squad entries out (they flow via squad_recall); author scope is resolveRecallScope.
      semanticSearch(query, { limit, type, agentId, personalOnly: true }),
    ]);
    // Tell the agent when the recency cap cut the meaning leg short (as `memory/retrieval.ts` does for
    // messages): otherwise "I have no record of that" cannot be told from "I did not read that far".
    const window = lastSemanticSearchWindow();
    const byMeaning = window.cap > 0;   // 0: the query got no vector, so only words were compared
    const windowNotice = !byMeaning
      ? '\n\n[search by meaning is off right now: only entries holding every word of the query were found. Try one distinctive word.]'
      : window.truncated
      ? `\n\n[searched the newest ${window.cap.toLocaleString('en-US')} vault entries only, nothing older`
        + ` than entry #${window.oldestRidConsidered} was scored by meaning. Narrow the query to reach older entries.]`
      : '';
    // A just-archived, still-unfiled session is searched by the letters the query asks for.
    const bridge = searchUnfiledArchives(agentId, query, { mode: 'substring' });

    // Exact letters first (newest-first, the order the walk returned them), then the meaning hits that
    // leg did not already return, in scan order: `bySearchRank` already put the newer of near-equal ties up.
    const letterIds = new Set(letterRows.map((r) => r.id));
    const hits: Array<{ entry: VaultEntry; similarity?: number }> = [
      ...letterRows.map((entry) => ({ entry })),
      ...meaningRows.filter((r) => !letterIds.has(r.id)).map((r) => ({ entry: r, similarity: r.similarity })),
    ].slice(0, limit);

    if (hits.length === 0) {
      // Nothing distilled, but the fact may sit in the just-archived session: surface it.
      if (bridge.length > 0) {
        return `No distilled vault entries matched "${query}" yet, but the just-archived previous session does:\n\n${formatUnfiledBridgeForSearch(bridge)}${windowNotice}`;
      }
      return `No vault entry matched "${query}" by ${byMeaning ? 'meaning or by its exact letters' : 'its words'}.${windowNotice}`;
    }

    // One renderer. A letter hit centres its snippet on the match; a meaning hit opens with the head.
    const lines = hits.map((h, i) => {
      const r = h.entry;
      const flags: string[] = [];
      if (r.isPinned) flags.push('pinned');
      if (r.isPermanent) flags.push('permanent');
      const flagStr = flags.length > 0 ? ` {${flags.join(',')}}` : '';
      const conf = r.confidence < 1.0 ? ` (confidence: ${r.confidence.toFixed(1)})` : '';
      let snippet: string;
      if (h.similarity === undefined) {
        const idx = r.content.toLowerCase().indexOf(query.toLowerCase());
        const start = idx === -1 ? 0 : Math.max(0, idx - 60);
        const end = idx === -1 ? SNIPPET_CHARS : Math.min(r.content.length, idx + query.length + 140);
        snippet = (start > 0 ? '…' : '') + r.content.slice(start, end) + (end < r.content.length ? '…' : '');
      } else {
        snippet = r.content.length > SNIPPET_CHARS ? `${r.content.slice(0, SNIPPET_CHARS)}…` : r.content;
      }
      const simStr = h.similarity === undefined ? '' : ` | Similarity: ${h.similarity.toFixed(2)}`;
      return `${i + 1}. [${r.type}${formatSourceNote(r.source)}]${flagStr}${conf} ${snippet}${formatCitationSuffix(r.citation)}\n   ID: ${r.id}${simStr} | Created: ${renderInstant(r.createdAt)}`;
    });

    const bridgeSection = bridge.length > 0 ? `\n\n${formatUnfiledBridgeForSearch(bridge)}` : '';
    recordVaultUse(hits.map((h) => h.entry.id));

    return `Found ${hits.length} vault entr${hits.length === 1 ? 'y' : 'ies'} for "${query}" (exact letters first, then by ${byMeaning ? 'meaning' : 'its words'}):\n\n${lines.join('\n\n')}${bridgeSection}\n\nUse vault_get(entry_id="…") for the full content, vault_update to correct, vault_forget to mark obsolete.${windowNotice}`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('vault_search failed', { error: msg }, agentId);
    return `Error searching vault: ${msg}`;
  }
}

// By-id guard for vault_get (read), vault_update and vault_forget (change): the main agent reaches every entry; a
// helper reaches its own, squad-shared and owner entries, and only reading follows the recall scope. Denials read as "not found".
function hiddenFrom(entry: { agentId: string; namespace: string | null }, callerAgentId: string, intent: 'read' | 'change'): boolean {
  if (isPrimaryAgent(callerAgentId) || entry.agentId === callerAgentId || entry.namespace !== null || entry.agentId === OWNER_VAULT_AGENT_ID) return false;
  return intent === 'change' || !resolveRecallScope(callerAgentId).includes(entry.agentId);
}

// The refusal line for vault_update and vault_forget, or null when the caller may change the entry. The Dreamer also
// reaches the main agent's entries, except any entry holding the owner's own words.
function changeRefusal(entry: { id: string; agentId: string; namespace: string | null; source: string; isPermanent: boolean }, callerAgentId: string): string | null {
  const dreamer = isDreamerAgent(callerAgentId);
  // A permanent main-agent entry is the owner's word-for-word rule: 3.5 wrote `source: 'agent'` for it, so its
  // permanence is the only mark left that these are the owner's own words.
  if (dreamer && (entry.source === 'owner' || entry.agentId === OWNER_VAULT_AGENT_ID || (isPrimaryAgent(entry.agentId) && entry.isPermanent))) {
    return `Refused: entry "${entry.id}" holds the owner's own words and stays as it is.`;
  }
  if (dreamer && isPrimaryAgent(entry.agentId)) return null;
  return hiddenFrom(entry, callerAgentId, 'change') ? `Error: Vault entry "${entry.id}" not found.` : null;
}

// ── vault_update ──
// Atomic content replacement that keeps the entry ID, with a required reason for auditability.
export async function executeVaultUpdate(
  agentId: string,
  args: Record<string, unknown>,
): Promise<string> {
  const entryId = args.entry_id as string;
  const newContent = args.new_content as string;
  const reason = args.reason as string;

  if (!entryId) return 'Error: entry_id is required.';
  if (!newContent) return 'Error: new_content is required.';
  if (!reason) return 'Error: reason is required (explain what changed and why).';

  const existing = getEntry(entryId);
  if (!existing) return `Error: Vault entry "${entryId}" not found.`;
  const blocked = changeRefusal(existing, agentId);
  if (blocked) return blocked;
  if (existing.isObsolete) {
    return `Error: Entry "${entryId}" is already marked obsolete. Use vault_remember to create a fresh entry instead.`;
  }

  // The same compression contract as vault_remember; the owner's entries, pinned entries and standing
  // instructions keep their length. A leading date stamp is not counted, as on vault_remember.
  if (existing.agentId !== OWNER_VAULT_AGENT_ID && !existing.isPinned && !isStandingInstruction(newContent)) {
    const refusal = compressionRefusal(existing.type, newContent.replace(/^\[\d{4}-\d{2}-\d{2}\]\s*/, ''), 'vault_update');
    if (refusal) return refusal;
  }

  const cutNote = isOverEntryLimit(newContent) ? `\n${AGENT_ENTRY_CUT_NOTE}` : '';
  let updated; try { updated = updateEntry(entryId, { content: newContent, source: entrySourceFor(agentId, { verbatim: false }) }); } catch (err) { if (err instanceof CredentialContentError) return err.message; throw err; }
  if (!updated) return `Error: Failed to update vault entry "${entryId}".`;

  logger.info('Vault entry updated', { id: entryId, reason, agentId });
  return `Updated [${updated.type}] entry ${entryId}.\nReason: ${reason}\nNew content (first 200 chars): "${updated.content.slice(0, 200)}${updated.content.length > 200 ? '…' : ''}"${cutNote}`;
}

// vault_get: full content of one entry, pairing with vault_search's compact snippets.
export function executeVaultExpand(
  agentId: string,
  args: Record<string, unknown>,
): string {
  const entryId = args.entry_id as string | undefined;
  if (!entryId) return 'Error: entry_id is required.';
  const entry = getEntry(entryId);
  if (!entry || hiddenFrom(entry, agentId, 'read')) return `Error: Vault entry "${entryId}" not found.`;

  const flags: string[] = [];
  if (entry.isPinned) flags.push('pinned');
  if (entry.isPermanent) flags.push('permanent');
  if (entry.isObsolete) flags.push('obsolete');
  const flagStr = flags.length > 0 ? ` {${flags.join(',')}}` : '';

  // Shows the FULL source (search and recall shorten file paths to a basename) so it can be re-opened.
  let sourceLine = '';
  if (entry.citation) {
    try {
      const c = JSON.parse(entry.citation) as { ref?: string; page?: number; section?: string };
      if (c && typeof c.ref === 'string' && c.ref.length > 0) {
        let s = c.ref;
        if (typeof c.page === 'number' && Number.isFinite(c.page)) s += ` p.${c.page}`;
        if (typeof c.section === 'string' && c.section.trim().length > 0) s += ` (${c.section.trim()})`;
        sourceLine = `Source: ${s}\n`;
      }
    } catch { /* malformed citation, skip the line */ }
  }

  return (
    `[${entry.type}${formatSourceNote(entry.source)}]${flagStr}\n` +
    `ID: ${entry.id}\n` +
    `Created: ${renderInstant(entry.createdAt)}\n` +
    (entry.tags && entry.tags.length > 0 ? `Tags: ${entry.tags.join(', ')}\n` : '') +
    sourceLine +
    `\n${entry.content}`
  );
}


export function executeVaultForget(
  agentId: string,
  args: Record<string, unknown>,
): string {
  const entryId = args.entry_id as string;
  const reason = args.reason as string;

  if (!entryId) return 'Error: entry_id is required.';
  if (!reason) return 'Error: reason is required (explain why this is no longer accurate).';

  // Check classification -- only sensei can forget
  const db = getDb();
  const agent = db.prepare('SELECT classification FROM agents WHERE id = ?').get(agentId) as { classification: string } | undefined;
  if (agent?.classification !== 'sensei') {
    return 'Error: Only Sensei agents can mark vault entries as obsolete.';
  }

  const entry = getEntry(entryId);
  if (!entry) return `Error: Vault entry "${entryId}" not found.`;
  const blocked = changeRefusal(entry, agentId);
  if (blocked) return blocked;
  if (entry.isObsolete) return `Entry "${entryId}" is already marked as obsolete.`;

  markObsolete(entryId, reason);
  return `Marked as obsolete: [${entry.type}] "${entry.content.slice(0, 80)}..."\nReason: ${reason}`;
}
