// The ROUGH TASKS batch: once per dreaming cycle, after the archives, the engine hands the Dreamer the tasks
// that went badly (vault/friction-census.ts) with their timelines and the CUE / LESSON / EVIDENCE / CONFIDENCE
// form, or NO_ENTRY; lessons are recorded through `lesson_record`. Sent as written (`verbatim`), not wrapped
// in the archive-processing instructions.

import { getDb } from '../db/connection.js';
import { setConfigValue } from '../config/config-value.js';
import { createLogger } from '../logger.js';
import { estimateTokens } from '../memory/budget.js';
import { timeline } from '../inspect/timeline.js';
import { markLessonCycleStart } from './lessons-store.js';
import { frictionCensus, type FrictionTask } from './friction-census.js';
import { ownerWords, ROW_COLS } from '../tracker/owner-words.js';

export interface RoughTasksBatch { ids: string[]; text: string; verbatim: true }

const logger = createLogger('rough-tasks-batch');

const HEADER = [
  'ROUGH TASKS (engine). These are tracker tasks that went badly or that the owner wrote about again while they were open, since the last cycle. For each one, read its timeline and answer in this form, or write NO_ENTRY if there is nothing to learn:',
  'CUE: the situation that should bring this lesson to mind, in the task\'s own terms',
  'LESSON: one sentence, what to do differently next time',
  'EVIDENCE: the event ids (the #numbers in the timeline) that show it',
  'CONFIDENCE: a number from 0 to 1',
  'Record each answer with lesson_record(task_id, cue, lesson, evidence_event_ids, confidence). A lesson is what a saved technique should have covered; anything else is NO_ENTRY. Lessons are not vault entries: do not save them with vault_remember. Then call complete_task.',
].join('\n');

/** The task's story as the inspect timeline tells it (every record that names the task: its events,
 *  its tool calls and their error fingerprints, receipts, deliveries, messages). The friction events
 *  are marked; over the allowance the oldest unmarked lines go first and the friction stays. */
function timelineOf(task: FrictionTask, allowanceTokens: number): string {
  const friction = new Set(task.eventIds);
  const lines = timeline({ task_id: task.taskId }, getDb()).split('\n').filter((l) => l.startsWith('[')).map((l) => {
    const id = /\bwork_events #(\d+)\b/.exec(l)?.[1];
    const marked = id !== undefined && friction.has(Number(id));
    return { marked, line: marked ? `${l}  <- friction` : l };
  });
  let total = lines.reduce((a, l) => a + estimateTokens(l.line), 0);
  for (let i = 0; i < lines.length && total > allowanceTokens; ) {
    if (lines[i].marked) { i++; continue; }
    total -= estimateTokens(lines[i].line);
    lines.splice(i, 1);
  }
  return lines.map((l) => l.line).join('\n');
}

/** The one kind that is not something the engine saw go badly: the owner wrote again in an open task. */
const onlyLaterWords = (t: FrictionTask): boolean => t.kinds.every((k) => k === 'owner_wrote_again');

/** The owner's own later words in a task, one line per link event. Each message is read through the one owner
 *  test, so an email gives the words the watcher stamped, never the quoted mail. */
function ownersLaterWords(task: FrictionTask): string[] {
  if (!task.kinds.includes('owner_wrote_again')) return [];
  const rows = getDb().prepare(`SELECT ${ROW_COLS} FROM work_events e
      JOIN messages ON messages.id = json_extract(e.payload, '$.reason')
      WHERE e.kind = 'audit' AND json_extract(e.payload, '$.entry_kind') = 'newer_instruction'
        AND e.id IN (${task.eventIds.map(() => '?').join(',')})`)
    .all(...task.eventIds) as Array<Parameters<typeof ownerWords>[0]>;
  return rows.flatMap((row) => {
    const words = ownerWords(row, 0);
    return words === null ? [] : [`Owner's later words (a correction or a follow-up; NO_ENTRY if it only adds to the task): "${words.slice(0, 500)}"`];
  });
}

/** `budgetTokens`: what the Dreamer's batches may hold (dream-batches.ts's one batch budget). */
export function buildRoughTasksBatch(sinceMs: number, budgetTokens: number): RoughTasksBatch | null {
  try {
    return buildBatch(sinceMs, budgetTokens);
  } catch (err) {
    // Lessons are a courtesy of the nightly cycle: a fault here must never stop the archives being filed.
    logger.warn('rough-tasks batch could not be built', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

function buildBatch(sinceMs: number, budgetTokens: number): RoughTasksBatch | null {
  // The tasks that only have the owner's later words go last: a task the engine saw go badly comes first.
  const rough = frictionCensus(sinceMs).sort((a, b) => Number(onlyLaterWords(a)) - Number(onlyLaterWords(b)));
  if (rough.length === 0) return null;
  markLessonCycleStart();   // the batch starts the cycle the one-lesson-per-task rule counts in
  const db = getDb();
  const clear = rough.filter((t) => !onlyLaterWords(t)).length;
  const laterWords = rough.length - clear;
  // A task that clearly went badly takes an even share; the later-words tasks share what those timelines left.
  const share = clear > 0 ? Math.floor(budgetTokens / clear) : 0;
  let used = 0;
  const sections: string[] = [];
  for (const t of rough) {
    const w = db.prepare('SELECT title, goal, state FROM work WHERE id = ?').get(t.taskId) as { title: string | null; goal: string | null; state: string };
    const last = onlyLaterWords(t);
    const story = timelineOf(t, last ? Math.floor(Math.max(0, budgetTokens - used) / laterWords) : share);
    if (!last) used += estimateTokens(story);
    sections.push([
      `── Task ${t.taskId}: ${w.title ?? '(untitled)'} [${w.state}] (rough because: ${t.kinds.join(', ')})`,
      ...(w.goal ? [`Goal: ${w.goal}`] : []),
      ...ownersLaterWords(t),
      'Timeline:',
      story,
    ].join('\n'));
  }
  return { ids: [], text: `${HEADER}\n\n${sections.join('\n\n')}`, verbatim: true };
}

// Where the last census ended: the window is "since the last cycle that finished", kept in the config table;
// the first cycle on a box looks back one nightly cadence (24 hours).
const CURSOR_KEY = 'dreamer.lessons_cursor_ms';
const NIGHTLY_MS = 24 * 60 * 60 * 1000;

export function lessonsCensusSince(now: number = Date.now()): number {
  try {
    const row = getDb().prepare('SELECT value FROM config WHERE key = ?').get(CURSOR_KEY) as { value: string } | undefined;
    const at = row ? Number(row.value) : NaN;
    if (Number.isFinite(at)) return at;
  } catch { /* fall through to the first-cycle window */ }
  return now - NIGHTLY_MS;
}

/** The cycle that started at `ms` finished: the next census starts there. */
export function advanceLessonsCensus(ms: number): void {
  try {
    setConfigValue(CURSOR_KEY, String(ms));
  } catch { /* the next census just looks back a little further */ }
}
