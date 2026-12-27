// What a page's changes find of the agent's own memory: the changes' words are embedded and searched in one
// pass, then the hits become lines. A hit already listed is not listed twice; at most 20 lines ever come back.

import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../../db/connection.js';
import { generateEmbedding } from '../../memory/embeddings.js';
import { retrieveByMeaning } from '../../memory/recall-lane.js';
import { getMessagesByIds, newestMessageSeq } from '../../memory/store.js';
import { normalizeCreatedAtUtc, renderInstant } from '../../memory/message-stamp.js';
import { conversationLabel } from '../../memory/party-label.js';
import { personWords, ownerWroteAfter } from '../../tracker/owner-words.js';
import { getPrimaryAgentId, getOwnerName } from '../../config/platform.js';
import { eventStart, initiativeOn, ownerNow, saidAboutBeingTold, storedSnapshot } from '../owner-now.js';
import { dueOf, armOwedClock } from '../../agent/v2/owed.js';
import { LIVE_ENGINE_EVENT_WHERE } from '../../agent/v2/counterparty.js';
import { sweepByRowid, insertEngineEventIfAbsent } from '../../memory/message-store.js';
import { agentOnCall } from '../../twilio/call-session.js';
import { raisedLines, toldOnDashboard } from '../raise/raises.js';
import { formatSourceNote } from '../../vault/entry-source.js';
import { getLatestDreamReport } from '../../vault/dream-reports.js';
import { semanticSearch, sqlUtcStamp } from '../../vault/store.js';
import { changesSince, type Change } from './changes.js';
import { readLookState, saveLookState, type LookState } from './state.js';

const MAX_RELATED = 20;

/** One of the older memories a look re-reads, kept with the date its line will show. */
export interface Reread { id: string; type: string; content: string; createdAt: string; source: string }

// The re-read picks ride the page's one search: the vault is searched once with what is going on now, and the
// one read of the hits keeps a memory younger than a week out, and one re-read inside two weeks out as well.
// Never re-read comes first, then whoever waited longest. A re-read is not a use, so nothing else is touched.
async function rereadSlice(k: number, liveSeed: string): Promise<Reread[]> {
  if (liveSeed === '') return [];
  let found: Array<{ id: string; type: string; content: string; source: string }> = [];
  try {
    found = await semanticSearch(liveSeed, { agentId: getPrimaryAgentId(), personalOnly: true, limit: 30, minSimilarity: 0.45 });
  } catch {
    return [];
  }
  if (found.length === 0) return [];
  const ids = found.map((e) => e.id);
  const waited = getDb().prepare(
    `SELECT id, created_at, looked_at FROM vault_entries
      WHERE id IN (${ids.map(() => '?').join(',')})
        AND created_at <= datetime('now', '-7 days')
        AND (looked_at IS NULL OR looked_at <= datetime('now', '-14 days'))
      ORDER BY looked_at IS NULL DESC, looked_at ASC LIMIT ?`,
  ).all(...ids, k) as Array<{ id: string; created_at: string }>;
  const bodies = new Map(found.map((e) => [e.id, e] as const));
  return waited.flatMap((w) => {
    const e = bodies.get(w.id);
    return e ? [{ id: w.id, type: e.type, content: e.content, createdAt: w.created_at, source: e.source }] : [];
  });
}

export async function relatedLines(primary: string, changes: Change[], picks: Reread[] = []): Promise<{ lines: string[]; labels: Record<string, string> }> {
  const queries: Array<{ text: string; embedding: Float32Array | null }> = [];
  for (const text of [...changes.map((c) => c.query), ...picks.map((p) => p.content)]) {
    let embedding: Float32Array | null = null;
    try { embedding = await generateEmbedding(text, { agentId: primary }); } catch { embedding = null; }
    queries.push({ text, embedding });
  }
  // Each brought-back line names its source: a change's own label, or the re-read it rode on. A pick is never
  // listed as a neighbour, neither of itself nor of another pick.
  const heads = [...changes.map((c) => c.label), ...picks.map((_, i) => `r${i + 1}`)];
  const pickIds = new Set(picks.map((p) => p.id));
  const excludeIds = new Set(changes.map((c) => c.ref).filter((r) => r.startsWith('msg:')).map((r) => r.slice('msg:'.length)));
  const answers = await retrieveByMeaning(primary, queries, {
    kinds: ['message', 'summary'], includeVault: true, includeArchives: true,
    excludeIds, perQuery: { message: 2, summary: 1, vault: 2 },
  });

  // What the lines need, one query per kind for all the hits together, and none when a list is empty:
  const inQuery = <T,>(sql: string, ids: string[]): T[] =>
    ids.length === 0 ? [] : getDb().prepare(sql).all(...ids) as T[];
  const msgIds = [...new Set(answers.flatMap((a) => a.msgHits.map((h) => h.sourceId)))];
  const summaryIds = [...new Set(answers.flatMap((a) => a.summaryHits.map((h) => h.sourceId)))];
  const vaultIds = [...new Set(answers.flatMap((a) => a.vaultHits.map((h) => h.id)))];
  const messages = new Map(msgIds.length ? getMessagesByIds(msgIds).map((m) => [m.id, m] as const) : []);
  const summaries = new Map(inQuery<{ id: string; content: string; created_at: string }>(
    `SELECT id, content, created_at FROM summaries WHERE id IN (${summaryIds.map(() => '?').join(',')})`, summaryIds,
  ).map((s) => [s.id, s] as const));
  const times = new Map(inQuery<{ id: string; created_at: string }>(
    `SELECT id, created_at FROM vault_entries WHERE id IN (${vaultIds.map(() => '?').join(',')})`, vaultIds,
  ).map((t) => [t.id, t.created_at] as const));

  const lines: string[] = [];
  const labels: Record<string, string> = {};
  const seen = new Set<string>();
  let n = 0;
  for (const [i, answer] of answers.entries()) {
    const forHead = heads[i] ?? '';
    for (const hit of answer.msgHits) {
      const m = messages.get(hit.sourceId);
      if (!m || seen.has(`msg:${hit.sourceId}`)) continue;
      if (m.origin?.kind === 'engine') continue;
      let text = m.content;
      if (m.origin?.kind === 'user') {
        text = personWords({ content: m.content, channel: m.origin.channel, inbound_meta: m.inboundMeta ?? null });
        if (text.trim() === '') continue;
      }
      seen.add(`msg:${hit.sourceId}`);
      n += 1;
      lines.push(`[m${n}] (for ${forHead}) ${renderInstant(m.createdAt)}, ${conversationLabel(m.conversationId) ?? m.role}: "${text.slice(0, 300)}"`);
      labels[`m${n}`] = `msg:${hit.sourceId}`;
    }
    for (const hit of answer.summaryHits) {
      const s = summaries.get(hit.sourceId);
      if (!s || seen.has(`sum:${hit.sourceId}`)) continue;
      seen.add(`sum:${hit.sourceId}`);
      n += 1;
      lines.push(`[m${n}] (for ${forHead}) summary of ${renderInstant(s.created_at)}: ${s.content.slice(0, 300)}`);
    }
    for (const hit of answer.vaultHits) {
      if (pickIds.has(hit.id) || seen.has(`vault:${hit.id}`)) continue;
      seen.add(`vault:${hit.id}`);
      n += 1;
      lines.push(hit.matter !== undefined
        ? `[m${n}] (for ${forHead}) (same matter: ${hit.matter}${formatSourceNote(hit.source ?? '')}) ${hit.content.slice(0, 200)}`
        : `[m${n}] (for ${forHead}) memory [${hit.type}${formatSourceNote(hit.source ?? '')}] of ${renderInstant(times.get(hit.id) ?? null)}: ${hit.content.slice(0, 300)}`);
      labels[`m${n}`] = `vault:${hit.id}`;
    }
    for (const line of answer.bridgeLines) {
      n += 1;
      lines.push(`[m${n}] (for ${forHead}) ${line}`);
    }
    if (lines.length >= MAX_RELATED) break;
  }
  return { lines: lines.slice(0, MAX_RELATED), labels };
}

// The gap is half his silence and at most 6 hours, so any silence of 12 hours or more gives the same gap as no message at all.
function ownerLastWroteAt(now: number): number | null {
  const primary = getPrimaryAgentId();
  return ownerWroteAfter(primary, now - 12 * 3_600_000, { limit: 1, newestFirst: true })[0]?.atMs ?? null;
}

// The owner picked 45 minutes: a look never comes closer together than that.
const MIN_GAP_MS = 45 * 60_000;
const MAX_GAP_MS = 6 * 3_600_000;

export function lookGap(now: number): number {
  const last = ownerLastWroteAt(now);
  if (last === null) return MAX_GAP_MS;
  return Math.min(MAX_GAP_MS, Math.max(MIN_GAP_MS, Math.floor((now - last) / 2)));
}

// A look is the lowest work there is, so it waits until the agent owes nothing at all, a promise whose time has come
// included: the owed clock's own answer, before it writes that promise's event. A read that throws counts as owing.
function owesNothing(now: number): boolean {
  try { return !dueOf(getPrimaryAgentId(), now).now; } catch { return false; }
}

// The morning after the nightly keeper: fresh eyes waits for the owner, so the report must be newer than the
// fresh-eyes look it last started, and the owner must have written since the report itself, not at 3 a.m.
function freshEyesDue(state: LookState): boolean {
  const report = getLatestDreamReport();
  if (!report) return false;
  const stamp = normalizeCreatedAtUtc(report.createdAt);
  const reportAt = stamp === null ? Number.NaN : Date.parse(stamp);
  if (!(reportAt > state.lastFreshEyesAt)) return false;
  return ownerWroteAfter(getPrimaryAgentId(), reportAt, { limit: 1, newestFirst: true }).length > 0;
}

export async function lookDue(now: number): Promise<boolean> {
  const primary = getPrimaryAgentId();
  const state = readLookState();
  if (!initiativeOn()) {
    // Retiring not-started looks and saving the disarmed state run once, on the tick the switch goes off, not every minute.
    if (state.armed) {
      const rows = getDb().prepare(
        `SELECT seq FROM messages WHERE agent_id = ? AND origin_intent = 'look' AND served_by_turn IS NULL AND swept_at IS NULL LIMIT 20`,
      ).all(primary) as Array<{ seq: number }>;
      for (const r of rows) sweepByRowid({ rowid: r.seq, agentId: primary, requireUnclaimed: true });
      saveLookState({ ...state, armed: false });
    }
    return false;
  }
  if (!state.armed) {
    // The switch was only just thrown: a report filed before it is not this look's morning-after report.
    saveLookState({
      armed: true, lastLookAt: now, lastFreshEyesAt: now, inFlight: null,
      cursors: {
        msgSeq: newestMessageSeq(primary) ?? 0, vaultAt: sqlUtcStamp(new Date(now)), vaultId: '',
        // The calendar is recorded by the first look, never compared with anything; the rest starts from now.
        calendarKeys: null, workClosedAt: now, workId: '', contactAt: sqlUtcStamp(new Date(now)), contactId: '',
      },
    });
    return false;
  }
  if ((getDb().prepare('SELECT status FROM agents WHERE id = ?').get(primary) as { status: string } | undefined)?.status !== 'idle') return false;
  // A look waits while a call with the main agent is live, as a promise does: the next tick after the call ends decides again.
  if (agentOnCall(primary)) return false;
  if (!owesNothing(now)) return false;
  if (getDb().prepare(`SELECT 1 FROM messages WHERE agent_id = ? AND origin_intent = 'look' AND seq > ? AND ${LIVE_ENGINE_EVENT_WHERE} LIMIT 1`).get(primary, state.cursors.msgSeq)) return false;
  // An outside start: the morning-after look waits for neither the gap nor a change.
  if (freshEyesDue(state)) return true;
  if (now - state.lastLookAt < lookGap(now)) return false;
  // No news, but the read passed the rows it examined: those cursors are saved, only when they moved, so an idle bed still writes nothing.
  const read = await changesSince(state.cursors);
  if (read.changes.length > 0) return true;
  if (JSON.stringify(read.cursors) !== JSON.stringify(state.cursors)) saveLookState({ ...state, cursors: read.cursors });
  return false;
}

// The page itself: who the owner is, what he can see now, what was raised before, what changed and what that brought back.
// A section with nothing in it says so, so a thin look still reads as a whole page.
const section = (lines: readonly string[]): string[] => (lines.length === 0 ? ['(nothing)'] : [...lines]);

// The stored calendar read, taken by the look alone to seed its re-reads: the titles of items starting within
// the next three days. A missing or stale read seeds nothing, as the reader answers everywhere.
function upcomingCalendarTitles(now: number): string[] {
  const snap = storedSnapshot(now);
  if (snap === null) return [];
  const until = now + 3 * 86_400_000;
  return (Array.isArray(snap.items) ? snap.items : []).flatMap((it) => {
    const start = eventStart(it.startISO);
    return it.title !== '' && start >= now && start < until ? [it.title] : [];
  });
}

export async function writeLook(now: number): Promise<boolean> {
  // Owed nothing is asked again here: a person may have written between the wake and the page.
  if (!owesNothing(now)) return false;
  const primary = getPrimaryAgentId();
  const state = readLookState();
  const { changes, cursors, leftOut } = await changesSince(state.cursors);
  const freshEyes = freshEyesDue(state);
  // Nothing changed: a page would be a paid turn for nothing, so no state moves and nothing is written.
  // A fresh-eyes look is the exception: its re-reads are its reason, and it is written without a change.
  if (changes.length === 0 && !freshEyes) return false;
  // What is going on now, as one text: open work's titles, what starts in the next three days, and this page's
  // own change lines. A long page cannot tip the seed past its bound.
  const openWork = getDb().prepare(
    `SELECT title FROM work WHERE agent_id = ? AND kind IN ('task', 'project') AND closed_at IS NULL ORDER BY updated_at DESC LIMIT 30`,
  ).all(primary) as Array<{ title: string }>;
  const liveSeed = [...openWork.map((w) => w.title), ...upcomingCalendarTitles(now), ...changes.map((c) => c.line)]
    .join('\n').slice(0, 2000);
  const picks = await rereadSlice(freshEyes ? 8 : 3, liveSeed);
  // A fresh-eyes look with no change and nothing to re-read has no page to write; it is still spent for this report.
  if (changes.length === 0 && picks.length === 0) { saveLookState({ ...state, lastFreshEyesAt: now }); return false; }
  const related = await relatedLines(primary, changes, picks);
  const owner = getOwnerName();
  const page = [
    `[SOURCE: LOOK, your own look at what changed; not a message from ${owner}]`,
    `[${owner} now]`,
    ownerNow(await saidAboutBeingTold(primary)),
    `Brought to ${owner} before (14 days):`,
    ...section(raisedLines(primary, now - 14 * 86_400_000, 10).map((l) => `- ${l}`)),
    'What changed since your last look:',
    ...section(changes.map((c) => c.line)),
    ...(leftOut > 0 ? [`(${leftOut} left out: ${owner} said not to raise them.)`] : []),
    'Older things these brought back:',
    ...section(related.lines),
    'Taking another look:',
    ...section(picks.map((p, i) => `[r${i + 1}] memory [${p.type}${formatSourceNote(p.source)}] of ${renderInstant(p.createdAt)}: ${p.content.slice(0, 300)}`)),
  ].join('\n');
  // The page's own labels name each change and each line it brought back; the state's cursors stand where they were.
  const labels: Record<string, string> = { ...related.labels };
  for (const c of changes) labels[c.label] = c.ref;
  picks.forEach((p, i) => { labels[`r${i + 1}`] = `vault:${p.id}`; });
  // Asked again after the last wait: the switch may have gone off, or a person written, while the page was built.
  if (!initiativeOn() || !owesNothing(now)) return false;
  // A fresh-eyes look is spent when it is written, not when it ends: it waits for no gap, so one whose turn was
  // cut short must not be written again before the next report.
  saveLookState({
    ...state, lastLookAt: now,
    ...(freshEyes ? { lastFreshEyesAt: now } : {}),
    inFlight: { cursors, labels, rereads: picks.map((p) => p.id), ...(freshEyes ? { freshEyes: true } : {}) },
  });
  insertEngineEventIfAbsent({ agentId: primary, id: uuidv4(), content: page, originIntent: 'look', work: null });
  armOwedClock();
  return true;
}

// The reaper's call: the one decider says when, and this never waits on the page it starts.
export async function kickLook(): Promise<void> {
  const now = Date.now();
  if (await lookDue(now)) await writeLook(now);
}

// The model's own endings: a look that ran to its end has served its changes; any other ending cut it short.
const LOOK_FINISHED = ['answered', 'no_reply_intended', 'park', 'handoff'];

/** The settle of one look's turn, called from the teardown: its rows leave the main view in one update, the
 *  trigger is retired when the turn was cut short, and the cursors move only when the turn ended finished.
 *  A trigger that is not the look's changes nothing at all. */
export function settleLook(agentId: string, turnNumber: number, triggerId: string): void {
  const db = getDb();
  const trigger = db.prepare(`SELECT seq, origin_intent FROM messages WHERE id = ?`).get(triggerId) as
    { seq: number; origin_intent: string | null } | undefined;
  if (!trigger || trigger.origin_intent !== 'look') return;
  const turn = db.prepare(
    `SELECT exit_reason, answer_message_id, started_at, ended_at FROM turns WHERE agent_id = ? AND turn_number = ?`,
  ).get(agentId, turnNumber) as { exit_reason: string | null; answer_message_id: string | null; started_at: string; ended_at: string } | undefined;
  const finished = turn !== undefined && LOOK_FINISHED.includes(turn.exit_reason ?? '');
  // The answer row is what the owner was told with: it stays in the main view only when the tell was on the dashboard.
  const keepAnswer = turn?.answer_message_id != null && toldOnDashboard(agentId, turnNumber) ? 1 : 0;
  db.prepare(
    `UPDATE messages SET origin_intent = 'look_work'
      WHERE agent_id = @agent AND (id = @trigger
        OR (turn_number = @turn AND origin_intent IS NULL AND (@keep = 0 OR id <> @answer)))`,
  ).run({ agent: agentId, trigger: triggerId, turn: turnNumber, keep: keepAnswer, answer: turn?.answer_message_id ?? '' });
  if (!finished) {
    // A look is never retried as an ordinary engine event: its changes come back by the cursor.
    sweepByRowid({ rowid: trigger.seq, agentId });
  }
  // Finished promotes the in-flight cursors to the standing ones; cut short, the standing ones wait.
  const state = readLookState();
  // A re-read is not a use: a finished look only notes that it looked, touching nothing else on the rows.
  const rereads = finished ? state.inFlight?.rereads ?? [] : [];
  if (rereads.length > 0) {
    db.prepare(`UPDATE vault_entries SET looked_at = datetime('now') WHERE id IN (${rereads.map(() => '?').join(',')})`).run(...rereads);
  }
  const cursors = finished && state.inFlight ? state.inFlight.cursors : state.cursors;
  saveLookState({
    ...state,
    cursors: finished ? { ...cursors, lookTurn: { from: turn.started_at, to: turn.ended_at } } : cursors,
    inFlight: null,
  });
}
