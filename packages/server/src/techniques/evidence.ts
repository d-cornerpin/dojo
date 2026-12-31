// What the records say about a saved technique: how the tasks that used it ended, how long it has lain unused, and
// which others are for nearly the same job. Facts for the owner, worked out when asked; nothing here changes a technique.

import { getDb } from '../db/connection.js';
import { taskScope } from '../work/tracker-view.js';
import { frictionCensus } from '../vault/friction-census.js';
import { vectorSearchMany } from '../memory/vector-search.js';
import { embeddingModelKey } from '../memory/embedding-model.js';
import { toMs } from '../inspect/scope.js';
import { COVERED_SIMILARITY, coveredJobs } from './distillation.js';
import { isUseSql } from './versioning.js';
import { draftDifference, listTechniques, type TechniqueMetadata } from './store.js';

const WINDOW_DAYS = 90;
const MIN_BAD_TASKS = 3;
const DAY_MS = 86400000;

interface TaskRecord { well: number; badly: number; badUses: Set<string> }

/** Per technique, the tasks that used it within the window, by how they ended. A turn with no task counts in neither;
 *  `badUses` are the uses behind the bad ones: one use in a job of several tasks is one. */
function taskRecords(since: number): Map<string, TaskRecord> {
  // Bounded by the window through each agent's closed tasks: a task that used a technique in it also ended in it.
  const rows = getDb().prepare(`
    SELECT u.technique_id AS id, w.id AS task, w.state AS state, MIN(u.id) AS use FROM agents a
      CROSS JOIN work w ON w.agent_id = a.id AND w.closed_at >= @since AND ${taskScope('w')} AND w.state IN ('done', 'failed')
      JOIN work_events e ON e.work_id = w.id AND e.kind = 'claim_turn' AND e.created_at >= @since
      JOIN technique_usage u ON u.turn_number = json_extract(e.payload, '$.turn_number')
        AND u.agent_id = COALESCE(json_extract(e.payload, '$.agent_id'), w.assignee_agent, w.agent_id)
     WHERE ${isUseSql('u')} AND u.used_at >= datetime(@since / 1000, 'unixepoch')
     GROUP BY u.technique_id, w.id`,
  ).all({ since }) as Array<{ id: string; task: string; state: string; use: string }>;
  // A follow-up from the owner is not by itself a sign that the task went badly.
  const troubled = new Set(frictionCensus(since, rows.map((r) => r.task))
    .filter((t) => t.kinds.some((k) => k !== 'owner_wrote_again')).map((t) => t.taskId));
  const records = new Map<string, TaskRecord>();
  for (const row of rows) {
    const record = records.get(row.id) ?? { well: 0, badly: 0, badUses: new Set<string>() };
    if (row.state === 'failed' || troubled.has(row.task)) {
      record.badly += 1;
      record.badUses.add(row.use);
    } else record.well += 1;
    records.set(row.id, record);
  }
  return records;
}

/** The techniques the owner may want to look at again, each with the reason. A published one is judged by its uses, unless
 *  they pinned it; any one is named when repeated work was left out of the learning because it looked like it. */
export function worthALook(now = Date.now()): Record<string, string> {
  const since = now - WINDOW_DAYS * DAY_MS;
  const records = taskRecords(since), covered = coveredJobs();
  const byItsUses = (t: TechniqueMetadata): string[] => {
    if (t.state !== 'published' || !t.enabled || t.pinned) return [];
    const seen = records.get(t.id);
    if (seen && seen.badUses.size >= MIN_BAD_TASKS && seen.badly > seen.well) {
      return [`Used in ${seen.well + seen.badly} tasks in ${WINDOW_DAYS} days; ${seen.badly} of them went badly.`];
    }
    // One the owner published again since its last use starts anew.
    const last = Math.max(toMs(t.lastUsedAt) ?? 0, toMs(t.publishedAt ?? t.createdAt) ?? now);
    return last < since ? [`Not used for ${Math.floor((now - last) / DAY_MS)} days.`] : [];
  };
  const byLikeness = (jobs: Array<{ title: string; runs: number }> = []): string[] => (jobs.length === 0 ? []
    : [`${jobs.reduce((n, job) => n + job.runs, 0)} finished jobs looked like this technique and were not drafted: ${jobs.map((job) => `"${job.title}"`).join(', ')}. If that is another kind of job, save a technique of its own for it.`]);
  return Object.fromEntries(listTechniques().flatMap((t) => {
    const reasons = [...byItsUses(t), ...byLikeness(covered[t.id])];
    return reasons.length > 0 ? [[t.id, reasons.join(' ')]] : [];
  }));
}

/** Up to three other techniques, in any state, for nearly the same job: closest first, from the stored vectors;
 *  `differs` is what the Trainer said a learned draft does otherwise than that one, which is named past the three too. */
export async function sameJob(id: string): Promise<Array<{ id: string; name: string; state: string; differs?: string }>> {
  const mine = getDb().prepare("SELECT embedding, dimensions FROM embeddings WHERE source_type = 'technique' AND source_id = ? AND embedding_model = ?")
    .get(id, embeddingModelKey()) as { embedding: Buffer; dimensions: number } | undefined;
  if (!mine) return [];
  const [found] = await vectorSearchMany([new Float32Array(mine.embedding.buffer, mine.embedding.byteOffset, mine.dimensions)], undefined,
    { kinds: ['technique'], limit: { technique: Infinity }, minSimilarity: COVERED_SIMILARITY });
  const said = draftDifference(id);
  const byId = new Map(listTechniques().map((t) => [t.id, t]));
  return found.technique.filter((hit) => hit.sourceId !== id).filter((hit, i) => i < 3 || hit.sourceId === said?.technique).flatMap((hit) => {
    const t = byId.get(hit.sourceId);
    return t ? [{ id: t.id, name: t.name, state: t.state, ...(said?.technique === t.id && { differs: said.how }) }] : [];
  });
}
