// What a page's changes find of the agent's own memory: the changes' words are embedded and searched in one
// pass, then the hits become lines. A hit already listed is not listed twice; at most 20 lines ever come back.

import { getDb } from '../../db/connection.js';
import { generateEmbedding } from '../../memory/embeddings.js';
import { retrieveByMeaning } from '../../memory/recall-lane.js';
import { getMessagesByIds, newestMessageSeq } from '../../memory/store.js';
import { renderInstant } from '../../memory/message-stamp.js';
import { conversationLabel } from '../../memory/party-label.js';
import { personWords, ownerWroteAfter } from '../../tracker/owner-words.js';
import { getPrimaryAgentId } from '../../config/platform.js';
import { initiativeOn } from '../owner-now.js';
import { nextOwed } from '../../agent/v2/owed.js';
import { LIVE_ENGINE_EVENT_WHERE } from '../../agent/v2/counterparty.js';
import { sweepByRowid } from '../../memory/message-store.js';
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