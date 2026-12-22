// What the owner is told about his routines: the missed-runs card and the failing-routine card.

import { createLogger } from '../logger.js';
import { getDb } from '../db/connection.js';
import { writeTaskLog } from '../tracker/task-log.js';
import { renderClockTime, renderInstant } from '../memory/message-stamp.js';
import { tellOwner, tellOwnerUntilHeWrites, ownerToldOf, ownerConditionCleared } from '../healer/owner-notices.js';

const logger = createLogger('scheduler');

export const MISSED_COUNT_CAP = 100;
export interface Missed { count: number; recentMs: number | null; cause: string }

/** Records the decision on the task's history and the log, then tells the owner on one card per task. Its count is
 *  every run missed since the routine last ran well; a card he has seen or dismissed is told again. */
export function tellMissedRuns(row: Record<string, unknown>, nowMs: number, m: Missed, done: string): void {
  const taskId = row.id as string;
  const title = (row.title as string | null) ?? 'A scheduled task';
  writeTaskLog({ taskId, fromEntity: 'scheduler', entryKind: 'auto_sweep', reason: m.cause, evidenceJson: JSON.stringify({ missed: m.count }),
    actionTaken: m.recentMs === null ? `skipped ${m.count} missed runs` : `caught up the run due ${renderInstant(m.recentMs)}, skipped any older ones` });
  logger.warn('Scheduler: missed runs', { taskId, title, missed: m.count, cause: m.cause, decision: m.recentMs === null ? 'skipped' : 'caught_up', catchUpDue: m.recentMs });
  const key = `missedruns:${taskId}`;
  if (!ownerToldOf(key)) ownerConditionCleared(key);
  const { n } = getDb().prepare(`SELECT COALESCE(SUM(json_extract(json_extract(payload, '$.evidence_json'), '$.missed')), 0) AS n FROM work_events
    WHERE work_id = ? AND kind = 'audit' AND json_extract(payload, '$.entry_kind') = 'auto_sweep' AND id > ?`).get(taskId, lastGoodRunEventId(taskId)) as { n: number };
  tellOwner(key, `"${title}" missed ${n}${m.count >= MISSED_COUNT_CAP ? ' or more' : ''} scheduled run${n === 1 ? '' : 's'} because ${m.cause}. ${done}`);
}

/** The id of the task's newest `occurrence_settled` event whose run closed `complete`, 0 when there is none:
 *  the boundary between its last good run and the failed runs the failing-routine card counts. */
function lastGoodRunEventId(taskId: string): number {
  return (getDb().prepare(
    `SELECT MAX(e.id) AS id FROM work_events e JOIN work w ON w.id = e.work_id
      WHERE w.kind = 'occurrence' AND w.parent_id = ? AND e.kind = 'occurrence_settled'
        AND json_extract(e.payload, '$.run_status') = 'complete'`,
  ).get(taskId) as { id: number | null } | undefined)?.id ?? 0;
}

/** One owner card per failing routine: the failed and undelivered runs since its last complete one. Silent while
 *  dismissed, spoken again once the owner writes, cleared by the `routine` kind check once a run closes complete. */
export function tellRoutineFailing(taskId: string): void {
  const good = lastGoodRunEventId(taskId);
  const counted = getDb().prepare(
    `SELECT COUNT(*) AS n,
            COALESCE(SUM(json_extract(e.payload, '$.run_status') = 'undelivered'), 0) AS u,
            MIN(e.created_at) AS since
       FROM work_events e JOIN work w ON w.id = e.work_id
      WHERE w.kind = 'occurrence' AND w.parent_id = ? AND e.kind = 'occurrence_settled' AND e.id > ?
        AND json_extract(e.payload, '$.run_status') IN ('failed', 'undelivered')`,
  ).get(taskId, good) as { n: number; u: number; since: number } | undefined;
  const error = watchError(taskId);
  if (!counted || (counted.n === 0 && !error)) return;
  const task = getDb().prepare('SELECT title, schedule_status FROM work WHERE id = ?')
    .get(taskId) as { title: string | null; schedule_status: string } | undefined;
  const title = task?.title ?? 'A routine';
  const parts: string[] = [];
  if (counted.u > 0) parts.push(`${counted.u} ended without the message it owes`);
  if (counted.n - counted.u > 0) parts.push(`${counted.n - counted.u} failed`);
  // A watch that cannot check has no failed run to count: its card is the check's error alone.
  const head = counted.n === 0 ? `"${title}" could not check: ${error}`
    : `"${title}" has not finished its last ${counted.n} scheduled run${counted.n === 1 ? '' : 's'}, since ${renderClockTime(counted.since)}: ${parts.join(', ')}${error ? ` and could not check: ${error}` : ''}`;
  tellOwnerUntilHeWrites(`routine:${taskId}`,
    `${head}. ${task?.schedule_status === 'completed' ? 'It will not run again' : 'The schedule goes on'}. Open it on the Tracker page to fix it, pause it or stop it.`);
}

/** Is the routine still failing: not abandoned, and its newest settled run ended failed or undelivered? The
 *  `routine` owner kind stands while this is true, so a complete run lets the sweep clear the card. */
export function routineStillFailing(taskId: string): boolean {
  const state = (getDb().prepare('SELECT state FROM work WHERE id = ?').get(taskId) as { state: string } | undefined)?.state;
  if (state === 'abandoned') return false;
  if (watchError(taskId)) return true;
  const row = getDb().prepare(
    `SELECT json_extract(e.payload, '$.run_status') AS run_status FROM work_events e JOIN work w ON w.id = e.work_id
      WHERE w.kind = 'occurrence' AND w.parent_id = ? AND e.kind = 'occurrence_settled'
      ORDER BY e.id DESC LIMIT 1`,
  ).get(taskId) as { run_status: string } | undefined;
  return row ? row.run_status === 'failed' || row.run_status === 'undelivered' : false;
}

/** Why the routine's watch last failed to check, null when its last check worked. */
function watchError(taskId: string): string | null {
  const raw = (getDb().prepare('SELECT watch_seen FROM work WHERE id = ?').get(taskId) as { watch_seen: string | null } | undefined)?.watch_seen;
  try { return (JSON.parse(raw ?? 'null') as { error?: string } | null)?.error ?? null; } catch { return null; }
}
