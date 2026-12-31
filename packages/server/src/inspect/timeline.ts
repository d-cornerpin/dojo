// The timeline of anything: every record of an agent, task, project, turn, conversation or time window merged
// into one ordered story (`records.ts` reads the tables; `logs.ts` adds the log's warn and error lines of the scope).
// task_id: the task's own events, plus what its assignee did in the turns that worked it (`claim_turn`,
// `work/task-turns.ts`), plus every row anywhere that names it. project_id: every descendant task's timeline plus
// the project's own events. turn: that agent's turn row and its calls, deliveries and messages.
// conversation, agent: every record of it in the window.
// No time and no narrower scope means the latest turn (the agent's, or anyone's); the result says so.

import type Database from 'better-sqlite3';
import { getReadOnlyDb } from '../db/connection.js';
import { readRecords, SOURCES, type Rec, type RecordScope, type Source } from './records.js';
import { logRecords } from './logs.js';
import { agentLabel, agentNames, latestTurnWindow, moreFollow, resolveAgent, resolveWindow, short, utc, VIEW_ROWS } from './scope.js';

export interface TimelineArgs {
  agent?: string; task_id?: string; project_id?: string; turn?: number; conversation?: string;
  since?: string; until?: string; around?: string;
  include?: Array<Source | 'logs'>;
  /** Only the rows linked to the task, none that merely names it in its text (no scan of message text). */
  linkedOnly?: boolean;
  /** Every record, not one page: for the engine's own readers. */
  whole?: boolean;
}

interface Resolved { scope: Omit<RecordScope, 'from' | 'to'>; title: string; agents: string[]; narrow: boolean; note?: string }

/** The turns that worked a task, each with the agent whose turn it was: its `claim_turn` records
 *  (`work/task-turns.ts`), and where it has none (a task worked before those were written) the turns its own
 *  `continued`/`stalled` records name. A record that names no agent is read as the holder's. */
function claimedTurns(db: Database.Database, workId: string, holder: string): { turnsOf: Array<{ agent: string; turns: number[] }>; recorded: boolean } {
  const q = (kinds: string, path: string) => db.prepare(
    `SELECT json_extract(payload, '${path}') AS t, coalesce(json_extract(payload, '$.agent_id'), ?) AS agent
      FROM work_events WHERE work_id = ? AND kind IN (${kinds}) AND json_valid(payload)`,
  ).all(holder, workId) as Array<{ t: number | null; agent: string }>;
  const claimed = q("'claim_turn'", '$.turn_number').filter((r) => typeof r.t === 'number');
  const rows = claimed.length > 0 ? claimed : q("'continued', 'stalled'", '$.turnNumber').filter((r) => typeof r.t === 'number');
  const turnsOf = [...new Set(rows.map((r) => r.agent))]
    .map((agent) => ({ agent, turns: [...new Set(rows.filter((r) => r.agent === agent).map((r) => r.t as number))] }));
  return { turnsOf, recorded: claimed.length > 0 };
}

function workTree(db: Database.Database, rootId: string): Array<{ id: string; kind: string; owner: string }> {
  return db.prepare(`
    WITH RECURSIVE tree(id) AS (SELECT id FROM work WHERE id = ? UNION SELECT w.id FROM work w JOIN tree t ON w.parent_id = t.id)
    SELECT w.id, w.kind, coalesce(w.assignee_agent, w.agent_id) AS owner FROM work w JOIN tree USING (id)`).all(rootId) as Array<{ id: string; kind: string; owner: string }>;
}

function resolve(db: Database.Database, a: TimelineArgs, names: Map<string, string>): Resolved | string {
  const root = a.task_id ?? a.project_id;
  if (root) {
    const tree = workTree(db, root);
    if (tree.length === 0) return `No task or project with id ${root}. Find ids with sql, e.g. select id, kind, title, state from work order by opened_at desc.`;
    const found = tree.map((w) => ({ w, ...claimedTurns(db, w.id, w.owner) }));
    const turnsOf = found.flatMap((f) => f.turnsOf);
    // No silent gaps: a task with no per-turn record shows only its own events and the calls that name it,
    // and the result says so.
    const unrecorded = found.filter((f) => !f.recorded && f.w.kind === 'task');
    const ids = unrecorded.map((f) => short(f.w.id)).join(', ');
    const one = unrecorded.length === 1;
    const gap = ' A turn that worked a task only through exec, files or mail, without serving it or touching it in the tracker, is not recorded against it.';
    const note = unrecorded.length === 0 ? gap.trim()
      : `Note: ${ids} ${one ? 'has' : 'have'} no per-turn record (${one ? 'it was' : 'they were'} not worked yet, or worked before turns were recorded against tasks), so the assignee's other calls in the turns that worked ${one ? 'it are' : 'them are'} not shown; only records that name ${one ? 'it' : 'them'}, and turns its continue/stall records name, are.${gap}`;
    const kind = a.project_id ? 'project' : 'task';
    const owners = [...new Set(tree.map((w) => w.owner))];
    return { scope: { ids: tree.map((w) => w.id), named: a.linkedOnly ? undefined : root, turnsOf }, title: `${kind} ${short(root)} (${owners.map((o) => agentLabel(names, o)).join(', ')})`, agents: owners, narrow: true, note };
  }
  const agent = a.agent ? resolveAgent(db, a.agent) : null;
  if (a.turn !== undefined) {
    if (!agent) return 'A turn number belongs to one agent: give agent as well as turn.';
    return { scope: { turnsOf: [{ agent: agent.id, turns: [a.turn] }] }, title: `turn ${a.turn} of ${agent.label}`, agents: [agent.id], narrow: true };
  }
  // A conversation is narrow already: its whole history, not the platform's latest turn.
  if (a.conversation) return { scope: { conversation: a.conversation }, title: `conversation ${short(a.conversation)}`, agents: agent ? [agent.id] : [], narrow: true };
  if (agent) return { scope: { agents: [agent.id] }, title: `agent ${agent.label}`, agents: [agent.id], narrow: false };
  return { scope: {}, title: 'the whole platform', agents: [], narrow: false };
}

export function timeline(a: TimelineArgs, db: Database.Database = getReadOnlyDb()): string {
  const names = agentNames(db);
  const r = resolve(db, a, names);
  if (typeof r === 'string') return r;
  let w = resolveWindow(db, a, r.agents[0] ?? null);
  if (typeof w === 'string') return w;
  if (!r.narrow && w.from === null && w.to === null && !a.around) w = latestTurnWindow(db, r.agents[0] ?? null) ?? w;
  const scope: RecordScope = { ...r.scope, from: w.from, to: w.to };
  const all = [...SOURCES, 'logs' as const];
  const wanted = all.filter((s) => !a.include?.length || a.include.includes(s));
  const recs: Rec[] = readRecords(db, scope, SOURCES.filter((s) => wanted.includes(s)), names, r.agents, a.whole ? -1 : VIEW_ROWS + 1);
  if (wanted.includes('logs')) recs.push(...logRecords(db, scope, r.agents));
  const order = new Map<string, number>(all.map((s, i) => [s, i]));
  recs.sort((x, y) => x.at - y.at || (order.get(x.source) ?? 0) - (order.get(y.source) ?? 0));
  const more = !a.whole && recs.length > VIEW_ROWS ? moreFollow(recs[VIEW_ROWS].at, w, a.around) : null;
  if (more) recs.length = VIEW_ROWS;
  const counts = wanted.map((s) => `${s} ${recs.filter((x) => x.source === s).length}`).join(' · ');
  const head = `Timeline of ${r.title}, ${w.note}: ${recs.length} record${recs.length === 1 ? '' : 's'}${more ? ' on this page' : ''} (${counts}).`;
  const note = r.note ? `\n${r.note}` : '';
  if (recs.length === 0) return `${head}${note}\nNothing was recorded in that scope and window.`;
  const body = recs.map((x) => `[${utc(x.at)}] ${x.text}`).join('\n');
  return `${head}${note}\n\n${body}\n\nEach line names its table and id; follow any of them up with sql (for example select * from audit_log where id = …).${more ? `\n${more}` : ''}`;
}
