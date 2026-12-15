// What a page's changes find of the agent's own memory: the changes' words are embedded and searched in one
// pass, then the hits become lines. A hit already listed is not listed twice; at most 20 lines ever come back.

import { getDb } from '../../db/connection.js';
import { generateEmbedding } from '../../memory/embeddings.js';
import { retrieveByMeaning } from '../../memory/recall-lane.js';
import { getMessagesByIds, newestMessageSeq } from '../../memory/store.js';
import { renderInstant } from '../../memory/message-stamp.js';
import { conversationLabel } from '../../memory/party-label.js';
import { personWords, ownerWroteAfter } from '../../tracker/owner-words.js';
import { getPrimaryAgentId, getOwnerName } from '../../config/platform.js';
import { initiativeOn, ownerNow, saidAboutBeingTold } from '../owner-now.js';
import { nextOwed, armOwedClock } from '../../agent/v2/owed.js';
import { LIVE_ENGINE_EVENT_WHERE } from '../../agent/v2/counterparty.js';
import { sweepByRowid, insertEngineEventIfAbsent } from '../../memory/message-store.js';
import { raisedLines, toldOnDashboard } from '../raise/raises.js';
import { sqlUtcStamp } from '../../vault/store.js';
import { changesSince, type Change } from './changes.js';
import { readLookState, saveLookState } from './state.js';

const MAX_RELATED = 20;

export async function relatedLines(primary: string, changes: Change[]): Promise<{ lines: string[]; labels: Record<string, string> }> {
  const queries: Array<{ text: string; embedding: Float32Array | null }> = [];
  for (const c of changes) {
    let embedding: Float32Array | null = null;
    try { embedding = await generateEmbedding(c.query, { agentId: primary }); } catch { embedding = null; }
    queries.push({ text: c.query, embedding });
  }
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
    const forChange = changes[i]?.label ?? '';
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
      lines.push(`[m${n}] (for ${forChange}) ${renderInstant(m.createdAt)}, ${conversationLabel(m.conversationId) ?? m.role}: "${text.slice(0, 300)}"`);
      labels[`m${n}`] = `msg:${hit.sourceId}`;
    }
    for (const hit of answer.summaryHits) {
      const s = summaries.get(hit.sourceId);
      if (!s || seen.has(`sum:${hit.sourceId}`)) continue;
      seen.add(`sum:${hit.sourceId}`);
      n += 1;
      lines.push(`[m${n}] (for ${forChange}) summary of ${renderInstant(s.created_at)}: ${s.content.slice(0, 300)}`);
    }
    for (const hit of answer.vaultHits) {
      if (seen.has(`vault:${hit.id}`)) continue;
      seen.add(`vault:${hit.id}`);
      n += 1;
      lines.push(hit.matter !== undefined
        ? `[m${n}] (for ${forChange}) (same matter: ${hit.matter}) ${hit.content.slice(0, 200)}`
        : `[m${n}] (for ${forChange}) memory [${hit.type}] of ${renderInstant(times.get(hit.id) ?? null)}: ${hit.content.slice(0, 300)}`);
      labels[`m${n}`] = `vault:${hit.id}`;
    }
    for (const line of answer.bridgeLines) {
      n += 1;
      lines.push(`[m${n}] (for ${forChange}) ${line}`);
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

// A look is the lowest work there is, so it waits until the agent owes nothing at all: a helper's result about to get its own turn must not also be put on a look's page. A read that throws counts as owing.
function owesNothing(now: number): boolean {
  try { return nextOwed(getPrimaryAgentId(), now, { pure: true }).length === 0; } catch { return false; }
}

export async function lookDue(now: number): Promise<boolean> {
  const primary = getPrimaryAgentId();
  const state = readLookState();
  if (!initiativeOn()) {
    // Retiring not-started looks runs once, on the tick the switch goes off, not every minute.
    if (state.armed) {
      const rows = getDb().prepare(
        `SELECT seq FROM messages WHERE agent_id = ? AND origin_intent = 'look' AND served_by_turn IS NULL AND swept_at IS NULL LIMIT 20`,
      ).all(primary) as Array<{ seq: number }>;
      for (const r of rows) sweepByRowid({ rowid: r.seq, agentId: primary, requireUnclaimed: true });
    }
    saveLookState({ ...state, armed: false });
    return false;
  }
  if (!state.armed) {
    saveLookState({
      armed: true, lastLookAt: now, inFlight: null,
      cursors: { msgSeq: newestMessageSeq(primary) ?? 0, vaultAt: sqlUtcStamp(new Date(now)), vaultId: '' },
    });
    return false;
  }
  if ((getDb().prepare('SELECT status FROM agents WHERE id = ?').get(primary) as { status: string } | undefined)?.status !== 'idle') return false;
  if (!owesNothing(now)) return false;
  if (getDb().prepare(`SELECT 1 FROM messages WHERE agent_id = ? AND origin_intent = 'look' AND ${LIVE_ENGINE_EVENT_WHERE} LIMIT 1`).get(primary)) return false;
  if (now - state.lastLookAt < lookGap(now)) return false;
  return (await changesSince(state.cursors)).changes.length > 0;
}

// The page itself: who the owner is, what he can see now, what was raised before, what changed and what that brought back.
// A section with nothing in it says so, so a thin look still reads as a whole page.
const section = (lines: readonly string[]): string[] => (lines.length === 0 ? ['(nothing)'] : [...lines]);

export async function writeLook(now: number): Promise<boolean> {
  // Owed nothing is asked again here: a person may have written between the wake and the page.
  if (!owesNothing(now)) return false;
  const primary = getPrimaryAgentId();
  const state = readLookState();
  const { changes, cursors, leftOut } = await changesSince(state.cursors);
  // Nothing changed: a page would be a paid turn for nothing, so no state moves and nothing is written.
  if (changes.length === 0) return false;
  const related = await relatedLines(primary, changes);
  const owner = getOwnerName();
  const page = [
    `[SOURCE: LOOK, your own look at what changed; not a message from ${owner}]`,
    `[${owner} now]`,
    ownerNow(await saidAboutBeingTold(primary)),
    `Brought to ${owner} before (14 days):`,
    ...section(raisedLines(primary, now - 14 * 86_400_000, 10).map((l) => `- ${l}`)),
    'What changed since your last look:',
    ...changes.map((c) => c.line),
    ...(leftOut > 0 ? [`(${leftOut} left out: ${owner} said not to raise them.)`] : []),
    'Older things these brought back:',
    ...section(related.lines),
  ].join('\n');
  // The page's own labels name each change and each line it brought back; the state's cursors stand where they were.
  const labels: Record<string, string> = { ...related.labels };
  for (const c of changes) labels[c.label] = c.ref;
  saveLookState({ ...state, lastLookAt: now, inFlight: { cursors, labels } });
  insertEngineEventIfAbsent({ agentId: primary, id: `look-${now}`, content: page, originIntent: 'look', work: null });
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
    `SELECT exit_reason, answer_message_id FROM turns WHERE agent_id = ? AND turn_number = ?`,
  ).get(agentId, turnNumber) as { exit_reason: string | null; answer_message_id: string | null } | undefined;
  const finished = LOOK_FINISHED.includes(turn?.exit_reason ?? '');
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
  saveLookState({
    ...state,
    cursors: finished && state.inFlight ? state.inFlight.cursors : state.cursors,
    inFlight: null,
  });
}