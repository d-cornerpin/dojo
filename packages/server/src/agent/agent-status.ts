// The one writer of an existing agent's `status`; a new row is born with its own.
// A leaf module, not in `loop.ts`: there it would close an import cycle and bind test mocks to its path.

import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { turnContext } from './turn-context.js';
import { markTurnsTerminated } from './v2/turn-record.js';
import type { AgentStatus } from '@dojo/shared';
import { agentStatusMoved } from './agent-owner-cards.js';
import { activeRuns, liveCalls, repliesMidSend } from './shared-state.js';

const logger = createLogger('agent-status');

/** The optional halves of the write. Absent = the plain shape. Never both. */
export interface StatusWriteOptions {
  readonly clearError?: boolean;
  readonly lastError?: string;
}

export function writeAgentStatus(
  agentId: string,
  status: AgentStatus,
  opts?: StatusWriteOptions,
): void {
  const db = getDb();
  if (opts?.lastError !== undefined) {
    db.prepare(`
      UPDATE agents SET status = ?, last_error = ?, last_error_at = datetime('now'), updated_at = datetime('now') WHERE id = ?
    `).run(status, opts.lastError, agentId);
  } else if (opts?.clearError) {
    db.prepare(`
      UPDATE agents SET status = ?, last_error = NULL, last_error_at = NULL, updated_at = datetime('now') WHERE id = ?
    `).run(status, agentId);
  } else {
    db.prepare(`
      UPDATE agents SET status = ?, last_error = CASE WHEN ? = 'paused' AND (instr(COALESCE(last_error, ''), '[budget_stop]') = 1 OR instr(COALESCE(last_error, ''), '[no_model_fits]') = 1) THEN NULL ELSE last_error END, updated_at = datetime('now') WHERE id = ?
    `).run(status, status, agentId);   // another pause over a park wins: the park's tag goes with it
  }
  agentStatusMoved(agentId, status); // an owner card whose status this left is over
  // An agent back at idle may be owed what waited while it was paused or in error: the one clock looks.
  if (status === 'idle') void import('./v2/owed.js').then((m) => m.armOwedClock());
  if (status === 'terminated') void import('./a2a-transport.js').then((m) => m.judgeKeptRequests(agentId));   // its kept requests are judged now
  if (status === 'terminated') void import('./session-forget.js').then((m) => m.forgetSessionScratch(agentId));
}

// THE ONE ANSWER to "is anything running now": the names of the agents with a live run, each once and sorted
// (a `working` row without one is stale, `isStaleWorkingRow`); `a reply being sent`, then `a phone call`, come last. Never throws.
export function busyWith(): string[] {
  const runningIds = [...activeRuns];
  const rowNames = new Map<string, string>();
  try {
    const rows = getDb().prepare('SELECT id, name FROM agents WHERE id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(runningIds)) as Array<{ id: string; name: string }>;
    for (const row of rows) rowNames.set(row.id, row.name);
  } catch { /* a failed read counts only what it could read */ }
  // An in-process run with no row is still running: it is named by its id.
  const names = new Set(rowNames.values());
  for (const id of runningIds) if (!rowNames.has(id)) names.add(id);
  const list = [...names].sort();
  if (repliesMidSend.size > 0) list.push('a reply being sent');
  if (liveCalls.size > 0) list.push('a phone call');
  return list;
}

// Diagnostic-only write; a caller holding both facts passes { lastError } to the status writers instead.
export function writeAgentLastError(agentId: string, lastError: string): void {
  getDb().prepare(`
    UPDATE agents SET last_error = ?, last_error_at = datetime('now'), updated_at = datetime('now') WHERE id = ?
  `).run(lastError, agentId);
}

// Clear the diagnostic only; the Healer's recovery chokepoint calls it once, deliberately.
export function clearAgentLastError(agentId: string): void {
  getDb().prepare(`
    UPDATE agents SET last_error = NULL, last_error_at = NULL, updated_at = datetime('now') WHERE id = ?
  `).run(agentId);
}

// Boot sweep: no turn survives a restart. A turn an older process left (started before `previousStartMs`;
// with no stamp, any but a working agent's newest) closes at its own start.
export function resetWorkingAgentsToIdleAtBoot(previousStartMs: number | null = null): number {
  // A look cut off here never reached its teardown, so it is settled once its turn is closed.
  const cutOff = getDb().prepare(`SELECT agent_id AS agentId, turn_number AS turnNumber, subject_id AS triggerId FROM turns
    WHERE ended_at IS NULL AND subject_kind = 'engine_event'`).all() as Array<{ agentId: string; turnNumber: number; triggerId: string }>;
  getDb().prepare(`UPDATE turns SET ended_at = started_at, exit_reason = 'terminated', answered = 0 WHERE ended_at IS NULL
    AND (unixepoch(started_at) < @prev OR (@prev IS NULL AND (agent_id NOT IN (SELECT id FROM agents WHERE status = 'working')
      OR turn_number < (SELECT MAX(o.turn_number) FROM turns o WHERE o.agent_id = turns.agent_id AND o.ended_at IS NULL))))`)
    .run({ prev: previousStartMs === null ? null : Math.floor(previousStartMs / 1000) });
  const open = getDb().prepare('SELECT DISTINCT agent_id AS id FROM turns WHERE ended_at IS NULL').all() as Array<{ id: string }>;
  let turnsClosed = 0;
  for (const c of open) turnsClosed += markTurnsTerminated(c.id);
  if (turnsClosed > 0) {
    logger.info(`Closed ${turnsClosed} turn record(s) left open by a run that died mid-turn, as 'terminated'`);
  }
  if (cutOff.length > 0) {
    void import('../services/look/look.js')
      .then((m) => { for (const t of cutOff) m.settleLook(t.agentId, t.turnNumber, t.triggerId); })
      .catch((err) => logger.warn('boot: a cut-off look could not be settled; its rows stay in the main view', { error: String(err) }));
  }
  return getDb().prepare("UPDATE agents SET status = 'idle' WHERE status = 'working'").run().changes;
}

/** Does the running turn answer a person (its conversation binding)? `undefined` while the turn has not said. */
export function turnUserFacing(agentId: string): boolean | undefined {
  const convKey = turnContext(agentId)?.convKey;
  return convKey === undefined ? undefined : !!convKey;
}

// THE ENGINE'S SEAM: write the status, then broadcast with the turn's own facts on the event.
export function setAgentStatus(
  agentId: string,
  status: AgentStatus,
  // Optional override so a caller holding the diagnostic writes both in ONE statement.
  opts?: StatusWriteOptions,
): void {
  try {
    // `undefined` is omitted from the frame so the client keeps its default.
    const userFacing = turnUserFacing(agentId);
    // Clear the diagnostic only on a clean 'idle' end: on 'working' it wipes each retry's error.
    writeAgentStatus(agentId, status, opts ?? (status === 'idle' ? { clearError: true } : undefined));
    // turnKind rides on 'working' so the composer stays quiet on pure A2A turns (unless wordy mode).
    const turnKind = status === 'working' ? turnContext(agentId)?.kind : undefined;
    broadcast({
      type: 'agent:status',
      agentId,
      status,
      ...(turnKind ? { turnKind } : {}),
      ...(userFacing !== undefined ? { userFacing } : {}),
    });
  } catch (err) {
    logger.warn('Failed to update agent status', {
      agentId,
      status,
      error: err instanceof Error ? err.message : String(err),
    }, agentId);
  }
}

export function mayEngineStartTurn(status: string | undefined): boolean {
  return status !== 'paused' && status !== 'error' && status !== 'terminated';
}

/** Answers for `agentId` from its stored status; a decline writes this one log line and nothing else. */
export function engineMayWake(agentId: string): boolean {
  const status = (getDb()
    .prepare('SELECT status FROM agents WHERE id = ?')
    .get(agentId) as { status?: string } | undefined)?.status;
  if (mayEngineStartTurn(status)) return true;
  logger.info('Engine wake declined: the agent is in a stop state', { agentId, status }, agentId);
  return false;
}
