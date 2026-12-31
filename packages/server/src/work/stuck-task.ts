// A STUCK TASK IN WORDS: the one source for the worker's hint, the project manager's report, the owner's card and the Healer's alert.
import { getDb } from '../db/connection.js';
import { renderInstant } from '../memory/message-stamp.js';
import { taskMovedAtSql } from './task-freshness.js';
import { workingExpr } from './terminal-states.js';
import { taskScope, holdWordsSql, holdWords } from './tracker-view.js';

/** What a task waits on and since when (`words` follow the title; `since`: its hand-in, else its last movement); null once it has ended. */
export function stuckTask(workId: string, clock: (at: number) => string | null = renderInstant) {
  const w = getDb().prepare(`SELECT w.title, w.state, w.hold_at AS heldAt, ${holdWordsSql('w')} AS hold, w.paused_until AS until,
      COALESCE((SELECT MAX(h.created_at) FROM work_events h WHERE h.work_id = w.id AND h.kind = 'handed_in' AND w.state = 'handed_in'), ${taskMovedAtSql('w')}) AS since
    FROM work w WHERE w.id = ? AND (${workingExpr('w', true)} OR w.state = 'handed_in')`)
    .get(workId) as { title: string | null; state: string; heldAt: number | null; hold: string; until: number | null; since: number } | undefined;
  if (!w) return null;
  const what = w.state === 'handed_in' ? 'has been handed in and waiting for a decision' : w.hold ? 'has been held' : 'has not moved';
  const from = clock((w.hold && w.heldAt) || w.since) ?? 'an unknown time';
  return { title: `"${w.title ?? workId}"`, held: !!w.hold, since: w.since, words: `${what} since ${from}${w.hold ? `: ${holdWords(w, clock)}` : ''}` };
}

/** The unfinished tasks left with an agent that broke, the newest five. */
export const tasksLeftWith = (agentId: string): string[] => (getDb().prepare(`SELECT w.id FROM work w
  WHERE ${taskScope('w')} AND w.agent_id = ? AND ${workingExpr('w', true)} ORDER BY w.updated_at DESC LIMIT 5`).all(agentId) as Array<{ id: string }>).map((t) => t.id);
