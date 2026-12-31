// Reader-only projection of a schedule's run history from its occurrence rows, served at
// `/api/tasks/:taskId/runs`. `occurrences.ts` claims and settles ONE occurrence; this file reads
// across a schedule's runs. State changes go through `transition()` via `settleOccurrence`.

import { getDb } from '../db/connection.js';
import { OCCURRENCE_KIND, OCCURRENCE_EVENT } from './event-kinds.js';
import { sqlTime } from './tracker-view.js';
import { RUN_STATUS_INCOMPLETE, countOf } from './measure-close-gate.js';
import { RUN_STATUS_UNDELIVERED } from './occurrences.js';
import { priceUnknownSql } from '../costs/tracker.js';

export type RunStatus = 'running' | 'complete' | 'failed' | 'skipped' | 'incomplete' | 'undelivered';

export interface OccurrenceRun {
  id: string;
  taskId: string;
  runNumber: number;
  /** Second-resolution text the dashboard parses with `parseUtc`. NEVER an input to a
   *  comparison, see `occurrenceOf`. */
  scheduledFor: string | null;
  startedAt: string | null;
  completedAt: string | null;
  status: RunStatus;
  /** The words the owner reads for a run that ended with items left, or that reached nobody. */
  statusLabel: string | null;
  assignedTo: string | null;
  agentName: string | null;
  resultSummary: string | null;
  createdAt: string | null;
  /** What the run's own turns' model calls cost; null when none was recorded. */
  costUsd: number | null;
  /** A call of the run was on a model with no rate, so its cost reads low. */
  unpriced: boolean;
}

const iso = (ms: number | null | undefined): string | null =>
  typeof ms === 'number' ? new Date(ms).toISOString() : null;

const secondsText = (ms: number | null | undefined): string | null => (typeof ms === 'number' ? sqlTime(ms) : null);

interface OccurrenceRunRow {
  id: string; parent_id: string; sequence: number; state: string;
  next_run_at: number | null; opened_at: number; closed_at: number | null;
  agent_id: string | null; notes: string | null; agent_name: string | null;
  run_status: string | null; items_left: number | null; unit: string | null;
  cost_usd: number | null; unpriced: number;
}

/** `abandoned` means two things; the settle event says which. With no settle event it reads as
 *  `skipped`. */
function runStatusOf(state: string, runStatusEvent: string | null): RunStatus {
  if (state === 'open' || state === 'claimed') return 'running';
  if (state === 'done') return 'complete';
  if (state === 'failed') return 'failed';
  if (runStatusEvent === RUN_STATUS_INCOMPLETE) return 'incomplete';
  if (runStatusEvent === RUN_STATUS_UNDELIVERED) return 'undelivered';
  return runStatusEvent === 'complete' ? 'complete' : 'skipped';
}

// The run's own turns' cost rows; the run is `t.root_kind = 'occurrence'` and `t.root_id = w.id`.
const RUN_COSTS = `cost_records c JOIN turns t ON t.agent_id = c.agent_id AND t.turn_number = c.turn_number`;

// A function, not a constant: the tracker's fragment is read when runs are listed, not when the module loads.
function runSelect() {
  return `
  SELECT w.id, w.parent_id, w.sequence, w.state, w.next_run_at, w.opened_at, w.closed_at,
         w.agent_id, w.notes, a.name AS agent_name,
         (SELECT json_extract(e.payload, '$.run_status') FROM work_events e
           WHERE e.work_id = w.id AND e.kind = '${OCCURRENCE_EVENT.settled}'
           ORDER BY e.id DESC LIMIT 1) AS run_status,
         (SELECT json_extract(e.payload, '$.items_left') FROM work_events e
           WHERE e.work_id = w.id AND e.kind = '${OCCURRENCE_EVENT.settled}'
           ORDER BY e.id DESC LIMIT 1) AS items_left,
         (SELECT json_extract(e.payload, '$.unit') FROM work_events e
           WHERE e.work_id = w.id AND e.kind = '${OCCURRENCE_EVENT.settled}'
           ORDER BY e.id DESC LIMIT 1) AS unit,
         (SELECT SUM(c.cost_usd) FROM ${RUN_COSTS} WHERE t.root_kind = 'occurrence' AND t.root_id = w.id) AS cost_usd,
         EXISTS (SELECT 1 FROM ${RUN_COSTS} JOIN models m ON m.id = c.model_id AND ${priceUnknownSql('m')} WHERE t.root_kind = 'occurrence' AND t.root_id = w.id) AS unpriced
    FROM work w
    LEFT JOIN agents a ON a.id = w.agent_id
   WHERE w.kind = '${OCCURRENCE_KIND}'`;
}

function mapRun(r: OccurrenceRunRow): OccurrenceRun {
  const status = runStatusOf(r.state, r.run_status);
  return {
    id: r.id,
    taskId: r.parent_id,
    runNumber: r.sequence,
    scheduledFor: secondsText(r.next_run_at),
    startedAt: iso(r.opened_at),
    completedAt: iso(r.closed_at),
    status,
    statusLabel: status === 'incomplete'
      ? (r.items_left === null ? 'Incomplete' : `Incomplete: ${countOf(r.items_left, r.unit ?? 'items')} left`)
      : status === 'undelivered' ? 'Reached nobody' : null,
    assignedTo: r.agent_id,
    agentName: r.agent_name,
    resultSummary: r.notes,
    createdAt: iso(r.opened_at),
    costUsd: r.cost_usd,
    unpriced: r.unpriced === 1,
  };
}

/** The runs a page of the history holds. */
export const RUN_PAGE = 50;

/** One schedule's runs, newest first: at most `limit`, those before run number `before` when it is given. */
export function listOccurrenceRuns(workId: string, before = Number.MAX_SAFE_INTEGER, limit = RUN_PAGE): OccurrenceRun[] {
  const rows = getDb().prepare(
    `${runSelect()} AND w.parent_id = ? AND w.sequence < ? ORDER BY w.sequence DESC LIMIT ?`,
  ).all(workId, before, limit) as OccurrenceRunRow[];
  return rows.map(mapRun);
}

/** One run's status by its own id, or null when no such run. A SCHEDULE id must not answer: it is
 *  not a run. */
export function occurrenceRunStatus(occurrenceId: string): RunStatus | null {
  // Deliberately not `runSelect()`: a status read must not depend on the `agents` join that only
  // the history projection needs for a display name.
  const r = getDb().prepare(
    `SELECT w.state,
            (SELECT json_extract(e.payload, '$.run_status') FROM work_events e
              WHERE e.work_id = w.id AND e.kind = '${OCCURRENCE_EVENT.settled}'
              ORDER BY e.id DESC LIMIT 1) AS run_status
       FROM work w WHERE w.kind = '${OCCURRENCE_KIND}' AND w.id = ?`,
  ).get(occurrenceId) as { state: string; run_status: string | null } | undefined;
  return r ? runStatusOf(r.state, r.run_status) : null;
}

