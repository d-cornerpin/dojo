// Model-directed text from this subsystem rides postAgentNotice (a user-role engine row the model sees),
// never a bare role='system' row, which the model-context builder strips. Bare system rows here may carry
// only dashboard/owner-only notes, never an imperative the model is expected to act on.
import { getDb } from '../db/connection.js';
import { taskScope, projectScope, msToText, sqlTime, tsToMs, STATE_TO_STATUS_SQL, scheduleRowColumns, scheduleRow, type TrackerStatus, stampColumns, unmetSteps } from '../work/tracker-view.js';
import { workSettled, noteUnsettled, ownerHoldStands, OWNER_HOLD_REFUSAL } from '../work/store.js';
import { patchWork, setTrackerStatus } from '../work/tracker-store.js';
import { setNextRun } from '../work/next-run.js';
import { parseWatch, describeWatch, firstRead, seenOf, DORMANT } from '../scheduler/watch.js';
import { nameOf } from '../healer/owner-notices.js';
import { activityScope, PEER_WORK_NOTE } from '../work/peer-origin.js';
import { commitmentPositionLine } from '../work/obligation-memory.js';
import { findTaskOriginChain, renderTaskOriginChain } from './origin-chain.js';
import { engineProofLine } from '../work/done/proof.js';
import { startWaitingTask } from '../work/done/effects.js';
import { renderTaskStamps, renderStepFacts, type TaskStampFields } from './task-stamps.js';
import { createLogger } from '../logger.js';
import { createProject, getProject, createTask, getTask, listTasks, listProjects, updateTask, updateProject, resolveTaskId, resolveDependencies, resolveProjectId, formatResolveError, setTaskStatusResult, broadcastTaskSettled } from './schema.js';
import { ensurePMAgentRunning } from './pm-agent.js';
import { injectTaskAssignmentNotification } from './notify.js';
import { writeTaskLog } from './task-log.js';
import { checkPlan, planRefusal, renderPlan, tasksFromPlan, explicitTasks, taskPlanMismatch } from '../work/plan.js';
import { planOfProject } from '../work/plan-store.js';
import { applyMeasureToTask, type MeasureReading } from './measure-gate.js';
import { normalizeTaskStatus, TERMINAL_STATUS_WORDS } from './task-status-words.js';
import { finishedScheduleRefusal, setsASchedule } from './finished-task-schedule.js';
import { taskReadWithNotes } from './task-notes-view.js';
import { linkLaterInstruction } from './later-instruction.js';
import { declareDeliverableOnSchedule, declaredDeliverableShape, findLiveRecurringTwin, DELIVERABLE_OWING_TASK_KINDS } from '../work/deliverable-declaration.js';
import { calculateNextRun, scheduledTaskFromRow, normalizeDbTimestamp, parseDaysOfWeek, wallToInstant, instantToWall, getBoxTimeZone, scheduleEnded, endInstantMs, type ScheduledTask } from '../scheduler/engine.js';
import { broadcast } from '../gateway/ws.js';
import { isPMAgent, isPrimaryAgent } from '../config/platform.js';
import { taskWriteRefusal, standardEditRefusal, escalationPointer, isLiveAgent } from '../work/row-authority.js';
import { turnContext, getWorkOriginForAgent } from '../agent/turn-context.js';
import { WORK_EDITABLE_TASK_FIELDS } from '../agent/work-verb-schema.js';
import { formatTimeForAgent } from '../services/format-time.js';
import { readModelTime } from '../services/model-time.js';
import { ageInWords } from '../work/hand-back-facts.js';
import { setHold, clearHold, ownerAskedToLift, holdOf } from '../work/done/hold.js';
import { ownerHoldRefusal } from '../work/done/decide.js';
import { workingExpr } from '../work/terminal-states.js';
import { delegatedTaskOf } from '../work/done/who-decides.js';
import { requestOfTurn } from '../work/job-continuation.js';
import { ASK_HIM, isOwnerRef } from '../work/owner-task.js';

const logger = createLogger('tracker-tools');

import { resolveAgentRef, compactCountNote, type ResolveResult } from '../agent/tool-helpers.js';

/** The live agent a new task goes to, by name or id; an ended one is refused, since nobody would work the task. */
function resolveAssignee(ref: string): ResolveResult {
  if (isOwnerRef(ref)) return { ok: false, error: ASK_HIM };
  const r = resolveAgentRef(ref);
  if (!r.ok) return { ok: false, error: `Error: ${r.error.replace(/^Error: /, '')}` };
  return isLiveAgent(r.id) ? r : { ok: false, error: `Error: agent "${nameOf(r.id)}" has ended, so nothing was opened. Give the work to a live agent, or spawn one with spawn_agent.` };
}

// The tracker read surfaces render the engine's stamp line from these columns; the live delivery-evidence
// join backfills rows that have no stamps.
function getTaskStampFields(taskId: string): TaskStampFields | null {
  try {
    return getDb().prepare(
      `SELECT w.id AS id, ${stampColumns('w')},
              w.step_number AS step_number, w.total_steps AS total_steps,
              w.parent_id AS project_id
         FROM work w WHERE w.id = ?`,
    ).get(taskId) as TaskStampFields | null;
  } catch {
    return null;
  }
}

export const modelTimeMs = (v: unknown): number | null => { const r = isSet(v) ? readModelTime(String(v)) : null; return r?.ok ? r.ms : null; };
const unreadableResumeTime = (v: unknown): string | null => (isSet(v) && modelTimeMs(v) === null
  ? `Error: resume_at="${String(v)}" is not a parseable datetime. Nothing was paused; re-call with an ISO 8601 time.` : null);
/** A time `scheduleError` accepted, as the ISO instant it means. */
const modelTimeIso = (v: string, tz?: unknown): string => { const r = readModelTime(v, tz); return r.ok ? new Date(r.ms).toISOString() : v; };
const zoneArg = (args: Record<string, unknown>): string | undefined => {
  const tz = args.local_timezone ?? args.tz;
  return typeof tz === 'string' && tz.trim() ? tz.trim() : undefined;
};

// A time still to come, to the nearest minute and in its two largest units: an age's rounding down reads a unit short.
function timeToCome(ms: number): string {
  const total = Math.round(Math.max(0, ms) / 60_000);
  const m = total >= 1440 ? Math.round(total / 60) * 60 : total;
  const parts = [m - (m % 1440), (m % 1440) - (m % 60), m % 60].filter(Boolean);
  return parts.slice(0, 2).map((p) => ageInWords(p * 60_000)).join(' ') || 'less than a minute';
}

// One-line wall-clock echo for any schedule write, so the local time sits beside the canonical UTC instant;
// formatTimeForAgent renders both forms.
function scheduleEchoLines(scheduledStartIso: string | null, nextRunIso: string | null): string[] {
  const lines: string[] = [];
  if (scheduledStartIso) {
    lines.push(`Scheduled (local): ${formatTimeForAgent(scheduledStartIso)}`);
  }
  if (nextRunIso) {
    lines.push(`Next run (local): ${formatTimeForAgent(nextRunIso)}, ${timeToCome(tsToMs(nextRunIso)! - Date.now())} from now`);
  }
  if (scheduledStartIso || nextRunIso) {
    lines.push('If this local time is NOT what the user asked for, re-call with the corrected time on the Mac\'s clock, "YYYY-MM-DDThh:mm" with no zone; the engine converts it.');
  }
  return lines;
}

const REPEAT_UNITS = ['minutes', 'hours', 'days', 'weeks', 'months', 'years', 'weekdays', 'specific_days'];
const isSet = (v: unknown): boolean => v !== undefined && v !== null && v !== '';

// Only a rhythm shorter than a day starts by itself; a day or longer asks for its first time.
const underADay = (unit: unknown): boolean => unit === 'minutes' || unit === 'hours';

// Why a schedule could never run, in one plain sentence, or null when it can. It judges the values the row
// holds after the write: `changes` over `current` (a new anchor is read from `changes` only). The agent
// doors and the dashboard's routes all ask this one check before they write.
export function scheduleError(changes: Record<string, unknown>, current: Record<string, unknown> = {}): string | null {
  const s: Record<string, unknown> = { ...current, anchor_time: undefined };
  for (const [k, v] of Object.entries(changes)) if (v !== undefined) s[k] = v;
  for (const time of [s.scheduled_start, s.anchor_time]) {
    const read = isSet(time) ? readModelTime(String(time), s.local_timezone ?? s.tz) : null;
    if (read && !read.ok) return `${read.why}, so the schedule could never run.`;
  }
  const interval = s.repeat_interval;
  const unit = isSet(s.repeat_unit) ? String(s.repeat_unit) : null;
  const num = typeof interval === 'number' ? interval : Number(interval);
  if (isSet(interval) && !(Number.isInteger(num) && num >= 1)) {
    return `The repeat interval "${String(interval)}" must be a whole number of 1 or more; zero, negative or fractional numbers cannot repeat.`;
  }
  if (unit && !REPEAT_UNITS.includes(unit)) return `The repeat unit "${unit}" is not one of: ${REPEAT_UNITS.join(', ')} ("weekly" is every 1 weeks).`;
  if (isSet(interval) && !unit) return 'A repeat interval needs a repeat unit, or the task would run once and never again.';
  if (unit && !isSet(interval) && unit !== 'specific_days') return `A repeat unit of "${unit}" needs a repeat interval (for example 1, for every ${unit.replace(/s$/, '')}).`;
  if (unit === 'specific_days' && !parseDaysOfWeek(isSet(s.repeat_days_of_week) ? String(s.repeat_days_of_week) : null)) {
    return 'A "specific days" repeat needs at least one weekday, or the task would run once and never repeat.';
  }
  if (unit && !isSet(s.scheduled_start)) return 'A repeating schedule needs a first run time, or it never runs.';
  return endError(changes, s) ?? (unit && s.repeat_end_type === 'on_date' && !hasFirstRun(changes, s)
    ? 'That end date has passed or comes before the first day this can run, so it would never run.' : null);
}

// A new start is read as the person's time; a stored one is the database's.
function hasFirstRun(changes: Record<string, unknown>, s: Record<string, unknown>): boolean {
  const tz = (s.local_timezone ?? s.tz ?? null) as string | null;
  const start = String(s.scheduled_start);
  return calculateNextRun(scheduledTaskFromRow({
    ...s, scheduled_start: changes.scheduled_start === undefined ? normalizeDbTimestamp(start) : modelTimeIso(start, tz),
    repeat_interval: Number(s.repeat_interval) || 1, anchor_time: null, run_count: 0, is_paused: 0, last_run_at: null, tz,
  })) !== null;
}

// A limit that cannot be read never ends the schedule, so it is refused with the rest.
function endError(changes: Record<string, unknown>, s: Record<string, unknown>): string | null {
  const type = isSet(s.repeat_end_type) ? String(s.repeat_end_type) : 'never';
  const value = isSet(s.repeat_end_value) ? String(s.repeat_end_value).trim() : '';
  if (type === 'after_count') {
    return /^\d+$/.test(value) && Number(value) >= 1 ? null
      : 'A schedule that ends after a count needs repeat_end_value, a whole number of 1 or more, or it never ends.';
  }
  if (type === 'on_date') {
    return Number.isNaN(endInstantMs(value, 'UTC'))
      ? 'A schedule that ends on a date needs repeat_end_value, a date like "2027-03-31", or it never ends.' : null;
  }
  if (type !== 'never') return `The repeat end type "${type}" is not one of: never, after_count, on_date.`;
  // A value with no type named would be dropped, and the schedule would never end.
  return isSet(changes.repeat_end_value) && !isSet(changes.repeat_end_type)
    ? 'A repeat_end_value needs repeat_end_type "after_count" or "on_date", or the schedule never ends.' : null;
}

// The agent doors' form of the schedule refusal: the plain sentence, then how a model fixes it.
function toolScheduleError(changes: Record<string, unknown>, current?: Record<string, unknown>): string | null {
  const why = scheduleError(changes, current);
  return why && `Error: ${why} Nothing was saved. Give a time on the Mac\'s clock, "YYYY-MM-DDThh:mm" with no zone (call `
    + 'get_current_time to resolve "tomorrow" or "in 2 hours"): a task\'s in scheduled_start, a reminder\'s first time in `when`, '
    + 'with local_timezone when the person named another zone; '
    + 'a repeat is repeat_interval with repeat_unit. If you do not know when it should run, ask the person you are talking to.';
}

// A task given to a group is held by one of its live members: an idle one first, then the least loaded.
export function groupMember(groupId: string): { ok: true; id: string } | { ok: false; error: string } {
  const db = getDb();
  if (!db.prepare('SELECT 1 FROM agent_groups WHERE id = ?').get(groupId)) {
    return { ok: false, error: `Error: agent group '${groupId}' does not exist. Nothing was assigned.` };
  }
  const member = db.prepare(`
    SELECT id FROM agents
    WHERE group_id = ? AND status IN ('idle', 'working') AND classification != 'sensei'
    ORDER BY
      CASE status WHEN 'idle' THEN 0 ELSE 1 END,
      (SELECT COUNT(*) FROM work w WHERE ${taskScope('w')} AND w.agent_id = agents.id AND ${workingExpr('w')}) ASC
    LIMIT 1
  `).get(groupId) as { id: string } | undefined;
  return member
    ? { ok: true, id: member.id }
    : { ok: false, error: `Error: nobody in agent group '${groupId}' is free to take work (its members are shut down or parked). Nothing was assigned; give it to a named agent instead.` };
}


const WAITS_FOR_A_STEP = 'waits for an earlier step; its holder is woken when that is approved';

// ── trackerCreateProject ──

export function trackerCreateProject(agentId: string, args: Record<string, unknown>, opts: { taskMeasures?: Array<MeasureReading | undefined>; scaleFacts?: string } = {}): string {
  try {
    const title = args.title as string;
    if (!title) return 'Error: title is required';

    const level = typeof args.level === 'number' ? args.level : 1;

    // A project opens with the plan its agent wrote (approach, and steps saying what, how at scale and how
    // done is known). The engine checks the parts are present and stores them without judging content.
    // Tasks are the plan's steps unless the caller passed its own, so a project always has a task for the
    // PM to poke.
    const planned = checkPlan(args.plan);
    const scale = opts.scaleFacts ? `\n\n${opts.scaleFacts}` : '';   // what the agent's tools do in one call, in front of it as it plans
    if (!planned.ok) return planRefusal(planned.error) + scale;
    const plan = planned.plan;
    const description = renderPlan(plan);
    const given = explicitTasks(args.tasks as Array<{ title: string; description?: string; goal?: string; assignedTo?: string; priority?: 'high' | 'normal' | 'low'; stepNumber?: number; dependsOn?: string[]; phase?: number }> | undefined);
    const mismatch = given ? taskPlanMismatch(given.length, plan) : null;
    if (mismatch) return planRefusal(mismatch) + scale;
    // Task i IS plan step i+1 (the board shows a task its own step), whatever step number the caller put on it.
    const tasksInput: NonNullable<typeof given> = given
      ? given.map((t, i) => ({ ...t, stepNumber: i + 1, description: t.description ?? plan.steps[i].how, goal: t.goal ?? plan.steps[i].done }))
      : tasksFromPlan(plan);

    // Resolve inline task assignees (name or short id -> full agent id) before anything is written:
    // assigned_to has a foreign key to agents(id), so a raw name would fail mid-create and strand an empty
    // project row. Same resolver and teaching error as the standalone work_open(kind="task") verb.
    for (const t of tasksInput) {
      const raw = t as Record<string, unknown>;
      const ref = (typeof raw.assignedTo === 'string' && raw.assignedTo) ||
                  (typeof raw.assigned_to === 'string' && raw.assigned_to) || '';
      if (ref.trim().length > 0) {
        const r = resolveAssignee(ref);
        if (!r.ok) return r.error;
        t.assignedTo = r.id;
      }
      const deps = resolveDependencies(t.dependsOn, agentId);
      if (!deps.ok) return `${deps.error} A task of this same call has no id yet: open the project without it, then set it with work_update(action="edit").`;
      t.dependsOn = deps.ids;
    }

    const result = createProject({
      origin: getWorkOriginForAgent(agentId, 'model'),
      title,
      description,
      level,
      createdBy: agentId,
      tasks: tasksInput,
      plan,
    });

    // Give every inline task a goal (PM cannot validate a task with none): the caller's goal, else the
    // task's description, else its title. Only fills when empty, never overwrites a real goal.
    const measureLines = result.taskIds.map((id, i) => { const m = opts.taskMeasures?.[i]; return m ? applyMeasureToTask(id, m, { setBy: agentId, atOpen: true }) : null; });
    for (let i = 0; i < result.taskIds.length; i++) {
      const id = result.taskIds[i];
      const t = getTask(id);
      if (!t) continue;
      if (unmetSteps(t.dependsOn).length > 0) {
        noteUnsettled(setTrackerStatus(id, 'on_deck', { by: 'agent', actorId: agentId, reason: WAITS_FOR_A_STEP }), 'work_open: waits for an earlier step', { taskId: id });
      }
      const provided = typeof tasksInput?.[i]?.goal === 'string' ? (tasksInput[i].goal as string).trim() : '';
      const goal = provided || (t.description ? t.description.trim() : '') || (t.title ? t.title.trim() : '');
      if (!goal) continue;
      try {
        if (!t.goal) noteUnsettled(patchWork(id, { goal }, { touch: false }), 'trackerCreateProject: goal backfilled onto an existing project', { taskId: id });
      } catch (err) {
        logger.warn('Failed to default goal on inline project task (non-fatal)', { taskId: id, error: err instanceof Error ? err.message : String(err) }, agentId);
      }
    }

    try {
      ensurePMAgentRunning();
    } catch (err) {
      logger.warn('Failed to ensure PM agent is running', {
        error: err instanceof Error ? err.message : String(err),
      }, agentId);
    }

    let taskSummary = '';
    if (result.taskIds.length > 0) {
      const taskLines = result.taskIds.map((id, i) => {
        const t = getTask(id);
        const step = t?.stepNumber !== null ? ` (step ${t?.stepNumber})` : '';
        const status = t?.status ?? 'on_deck';
        return `  ${i + 1}. "${t?.title ?? 'Unknown'}", ID: ${id}${step} [${status}]${measureLines[i] ? ` ${measureLines[i]}` : ''}`;
      });
      taskSummary = `\nTasks (${result.taskIds.length}):\n${taskLines.join('\n')}`;
    }

    // Notify assignees of nested tasks (skips the creator's own), as trackerCreateTask does.
    for (const taskId of result.taskIds) {
      const t = getTask(taskId);
      // A step that waits is woken when the one before it is approved.
      if (!t || !t.assignedTo || t.status === 'on_deck') continue;
      injectTaskAssignmentNotification({
        assignedAgentId: t.assignedTo,
        creatorAgentId: agentId,
        taskId,
        title: t.title,
        description: t.description ?? null,
        projectId: result.projectId,
        priority: t.priority ?? null,
      });
    }

    return `[OK] project_id=${result.projectId} | title=${title}\n\nProject created successfully.\n\n${description}${taskSummary}${scale}`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('trackerCreateProject failed', { error: msg }, agentId);
    return `Error creating project: ${msg}`;
  }
}

// ── trackerCreateTask ──

export async function trackerCreateTask(agentId: string, args: Record<string, unknown>, opts: { measure?: MeasureReading } = {}): Promise<string> {
  try {
    const title = args.title as string;
    if (!title) return 'Error: title is required';

    const projectId = args.projectId as string | undefined;
    const description = args.description as string | undefined;
    // Goal is required on every new task: PM compares result and evidence against it. Accepts `goal` or the
    // legacy alias `goal_description`; an empty string is rejected.
    let goal = typeof args.goal === 'string' ? args.goal.trim() : '';
    if (!goal && typeof description === 'string' && description.trim()) {
      // A goal the caller omitted defaults to the description (logged).
      goal = description.trim();
      logger.info('work_open(kind="task"): goal omitted, defaulted from description', { agentId, title }, agentId);
    }
    if (!goal) {
      return 'Error: `goal` is required. One-sentence definition of done that PM will compare result + evidence against. Example: goal="migrate all 12 routes under packages/server/src/gateway/routes/ to the new auth middleware, with each route\'s tests passing".';
    }
    // Default assigned_to to the calling agent; an agent name is resolved to its id.
    let assignedTo = (args.assignedTo as string | undefined) ?? agentId;
    if (assignedTo) {
      const r = resolveAssignee(assignedTo);
      if (!r.ok) return r.error;
      assignedTo = r.id;
    }
    if (projectId) {
      const projectRow = getDb().prepare(`SELECT 1 FROM work w WHERE ${projectScope('w')} AND w.id = ?`).get(projectId);
      if (!projectRow) {
        return `Error: project '${projectId}' does not exist (it may have been deleted or completed). Call work_update(action="list") to see current projects, or omit projectId to start a fresh one.`;
      }
    }
    const priority = args.priority as 'high' | 'normal' | 'low' | undefined;
    const stepNumber = args.stepNumber as number | undefined;
    const deps = resolveDependencies(args.dependsOn, agentId);
    if (!deps.ok) return deps.error;
    const phase = args.phase as number | undefined;

    const timeAsked = isSet(args.scheduled_start);
    // Such a rhythm with no first time starts now; a reminder first comes after one interval.
    const startsItself = !isSet(args.scheduled_start) && underADay(args.repeat_unit);
    const wait = args.kind === 'reminder' && !args.watch ? (Number(args.repeat_interval) || 0) * (args.repeat_unit === 'hours' ? 3_600_000 : 60_000) : 0;
    if (startsItself) args.scheduled_start = new Date(Date.now() + wait).toISOString();
    const parsedWatch = args.watch ? parseWatch(args.watch) : null;
    // A dormant watch runs once per arming unless a type is named; its value alone is the count.
    const dormant = !!parsedWatch?.ok && DORMANT.has(parsedWatch.watch.kind);
    if (dormant && !isSet(args.repeat_end_type)) {
      args.repeat_end_type = 'after_count';
      if (!isSet(args.repeat_end_value)) args.repeat_end_value = '1';
    }
    { const no = toolScheduleError(args); if (no) return no; }
    if (parsedWatch && !parsedWatch.ok) return `Error: ${parsedWatch.error} Nothing was saved.`;
    const watch = parsedWatch?.ok ? parsedWatch.watch : null;
    const reads = watch?.kind === 'page' || watch?.kind === 'command';
    if (reads && !(args.repeat_interval && args.repeat_unit)) return 'Error: A page or command watch needs how often to check: repeat_interval with repeat_unit. Nothing was saved.';
    // The zone the person named is kept with the row, so its repeats keep that clock too.
    const resolvedScheduleZone = zoneArg(args) ?? null;
    for (const k of ['scheduled_start', 'anchor_time'] as const) if (isSet(args[k])) args[k] = modelTimeIso(String(args[k]), resolvedScheduleZone);
    // A repeat whose first time has passed starts at its next real time; the anchor keeps the time asked for.
    if (!watch && args.repeat_interval && args.repeat_unit && Date.parse(String(args.scheduled_start)) < Date.now() - 5 * 60_000) {
      if (!isSet(args.anchor_time)) args.anchor_time = args.scheduled_start;
      args.scheduled_start = calculateNextRun(scheduledTaskFromRow({
        ...args, id: '', repeat_interval: Number(args.repeat_interval), run_count: 0, is_paused: 0,
        last_run_at: args.scheduled_start, tz: resolvedScheduleZone, schedule_status: 'waiting',
      })) ?? args.scheduled_start;
    }
    if (watch?.kind === 'no_reply' && !isSet(args.scheduled_start)) return 'Error: A no_reply watch needs the day to look: `when` for a reminder, scheduled_start for a task. Nothing was saved.';
    if (watch && !isSet(args.scheduled_start)) args.scheduled_start = new Date().toISOString();
    if (args.assigned_to_group) {
      const member = groupMember(String(args.assigned_to_group));
      if (!member.ok) return member.error;
      assignedTo = member.id;
    }
    let unreadMailboxes: string[] = [];
    if (watch?.kind === 'no_reply') {
      const found = await (await import('../tools/unified-read.js')).lastMailTo(assignedTo, nameOf(assignedTo), watch.person, watch.subject);
      if ('error' in found) return `Error: ${found.error} Nothing was saved.`;
      watch.mail = found.mail;
      unreadMailboxes = found.unread;
    }

    // Duplicate guard: the request this turn serves is already a helper's task, or a tool-error loop re-creates a
    // task with the exact title and time by the same creator and assignee within 5 minutes. allow_duplicate=true overrides it.
    const allowDuplicate = (args.allow_duplicate as boolean) ?? false;
    if (!allowDuplicate) {
      const delegated = args.kind === 'reminder' ? null : delegatedTaskOf(agentId, requestOfTurn(agentId));
      if (delegated) return `Error: this request is already task ${delegated.id.slice(0, 8)}, held by ${delegated.holder}; nothing opened. If this is separate work, re-call with allow_duplicate=true.`;
      const db = getDb();
      const exact = db.prepare(`
        SELECT w.id AS id, substr(w.id, 1, 8) as id8 FROM work w
        WHERE ${taskScope('w')} AND w.requester_id = ?
          AND LOWER(w.title) = LOWER(?)
          AND CASE WHEN ? THEN w.repeat_interval IS ? AND w.repeat_unit IS ? ELSE w.scheduled_start IS ? OR (? AND w.watch_json IS NOT NULL) END
          AND COALESCE(w.assignee_agent, '') = COALESCE(?, '')
          AND ${workingExpr('w', true)}
          AND w.opened_at >= ?
        ORDER BY w.opened_at DESC
        LIMIT 1
      `).get(agentId, title, startsItself ? 1 : 0, args.repeat_interval ?? null, args.repeat_unit ?? null, tsToMs(args.scheduled_start as string | undefined), watch ? 1 : 0, assignedTo ?? null, Date.now() - 5 * 60_000) as { id: string; id8: string } | undefined;
      if (exact) {
        return (
          `Error: a task with this exact title and time was created by you in the last 5 minutes (id=${exact.id8}, assigned to the same agent). ` +
          `If you meant to update that task, call work_update(action="status") / work_update(action="edit") on id=${exact.id8}. ` +
          `If this is genuinely separate work that happens to share a title, re-call with allow_duplicate=true.`
        );
      }
    }

    // Duplicate recurring guard. Unlike the prongs above it has NO time window: a live recurring schedule
    // is a standing instruction, so two with the same owner, title, cadence and deliverable shape would be carried
    // out twice indefinitely. Cadence is repeat_interval + repeat_unit + repeat_days_of_week, deliberately
    // not the anchor (a recreated twin usually has a different one). The deliverable shape comes from the
    // declaration in work/deliverable-declaration.ts. Only live schedules count, so replacing a stopped one
    // stays allowed. allow_duplicate overrides it, the same flag as the prongs above.
    let judged: Awaited<ReturnType<typeof declaredDeliverableShape>> | undefined;
    if (!allowDuplicate && args.repeat_interval) {
      const shape = judged = await declaredDeliverableShape({
        kind: args.kind as string | undefined,
        title,
        description: description ?? null,
        goal,
        hasSchedule: true,
        agentId,
      });
      if (shape && DELIVERABLE_OWING_TASK_KINDS.includes(shape.shape)) {
        const twin = findLiveRecurringTwin({
          creatorId: agentId,
          shape: shape.shape,
          repeatInterval: (args.repeat_interval as number | undefined) ?? null,
          repeatUnit: (args.repeat_unit as string | undefined) ?? null,
          repeatDaysOfWeek: (args.repeat_days_of_week as string | undefined) ?? null,
          title,
          slot: shape.shape === 'reminder' ? { zone: resolvedScheduleZone ?? getBoxTimeZone(), at: watch ? null : tsToMs((args.anchor_time ?? args.scheduled_start) as string | undefined) } : undefined,
        });
        if (twin) {
          const id8 = twin.id.slice(0, 8);
          const nextRun = twin.nextRunAt ? new Date(twin.nextRunAt).toISOString() : null;
          return (
            `Error: a recurring "${shape.shape}" on this exact schedule already exists and is still live: `
            + `"${twin.title ?? twin.id}" (id=${id8}${nextRun ? `, next run ${nextRun}` : ''}). `
            + `Creating this one would deliver the same thing twice, every time, for ever.\n\n`
            + `If you are FIXING the existing one (wrong time, wrong wording, wrong timezone), edit it: `
            + `work_update(action="edit") on id=${id8}. If you are REPLACING it, stop the old one first: `
            + `work_schedule(action="pause") on id=${id8}, `
            + `then create this. If you genuinely want both to fire, re-call with allow_duplicate=true.`
          );
        }
      }
    }

    const taskId = createTask({
      origin: getWorkOriginForAgent(agentId, (args.kind as string | undefined) === 'reminder' ? 'reminder' : 'model'),
      projectId,
      title,
      description,
      assignedTo,
      createdBy: agentId,
      priority,
      stepNumber,
      dependsOn: deps.ids,
      phase,
      kind: args.kind as string | undefined,
      // The goal rides the INSERT so the announcement frame is complete rather than patched after the
      // broadcast.
      goal,
    });
    const measureSet = opts.measure ? applyMeasureToTask(taskId, opts.measure, { setBy: agentId, atOpen: true }) : null;

    // The view createTask put on the wire. Later writes (on_deck transition, fire time, group) change the
    // row after it, so the settle frame at the end compares against this one and corrects the wire if the
    // row moved.
    const announced = getTask(taskId);

    // 'on_deck' is for work that is not to start yet: a future scheduled_start (the scheduler moves it to
    // in_progress at fire time) or an earlier step not done. Everything else lands in_progress so the
    // assignee and PM keep seeing it as work to do.
    const scheduledStart = args.scheduled_start as string | undefined;
    // True only when scheduled_start is in the future (a past one means fire ASAP and lands in_progress) or
    // repeat_interval is set (recurring tasks always go through the scheduler).
    const scheduledStartIsFuture = !!(
      scheduledStart && new Date(scheduledStart).getTime() > Date.now()
    );
    const hasFutureSchedule = scheduledStartIsFuture || !!args.repeat_interval || !!watch;
    const waitsForStep = unmetSteps(deps.ids).length > 0;
    const notYet = hasFutureSchedule || waitsForStep;
    if (notYet) {
      try {
        const reason = hasFutureSchedule ? 'scheduled for later; the scheduler owns the move to in_progress at fire time' : WAITS_FOR_A_STEP;
        noteUnsettled(setTrackerStatus(taskId, 'on_deck', { by: 'agent', actorId: agentId, reason }), 'work_open: not to start yet', { taskId });
      } catch { /* ignore */ }
    }

    try {
      ensurePMAgentRunning();
    } catch (err) {
      logger.warn('Failed to ensure PM agent is running', {
        error: err instanceof Error ? err.message : String(err),
      }, agentId);
    }

    if (scheduledStart) {
      const repeatInterval = args.repeat_interval as number | undefined;
      const repeatUnit = args.repeat_unit as string | undefined;
      const repeatEndType = (args.repeat_end_type as string | undefined) ?? 'never';
      const repeatEndValue = args.repeat_end_value as string | undefined;
      // specific_days uses an explicit day-of-week allowlist, already normalized to CSV-of-ints by the
      // dispatcher.
      const repeatDaysOfWeek = args.repeat_days_of_week as string | undefined;
      // anchor_time defaults to scheduled_start (wall-clock alignment of recurring runs); the caller may
      // override it, e.g. anchor at 06:00 though the task is created at 14:23.
      const anchorTime = (args.anchor_time as string | undefined) ?? (repeatInterval ? scheduledStart : undefined);

      // The row's own zone reaches the very first advance too.
      const nextRun = calculateNextRun(scheduledTaskFromRow({
        id: taskId, scheduled_start: scheduledStart, repeat_interval: repeatInterval ?? null, repeat_unit: repeatUnit ?? null,
        repeat_end_type: repeatEndType, repeat_end_value: repeatEndValue ?? null, repeat_days_of_week: repeatDaysOfWeek ?? null,
        anchor_time: anchorTime ?? null, tz: resolvedScheduleZone, schedule_status: 'waiting',
      }));

      // A dormant watch has no time of its own; a calendar watch reads at once.
      noteUnsettled(setNextRun(taskId, {
        at: dormant ? null : watch?.kind === 'calendar' ? Date.now() : tsToMs(nextRun),
        reason: 'a schedule was created; this is its first fire time',
        alongside: {
          scheduled_start: tsToMs(scheduledStart), repeat_interval: repeatInterval ?? null,
          repeat_unit: repeatUnit ?? null, repeat_end_type: repeatEndType,
          repeat_end_value: repeatEndValue ?? null, repeat_days_of_week: repeatDaysOfWeek ?? null,
          anchor_local: anchorTime ?? null, schedule_status: 'waiting',
          // The declared per-reminder zone, persisted; NULL means the box timezone.
          tz: resolvedScheduleZone,
          watch_json: watch ? JSON.stringify(watch) : null,
        },
      }), 'trackerCreateTask: schedule recorded', { taskId });

      // Declare what this schedule owes a person, once, after the schedule columns (whether it is scheduled
      // is an input). Idempotent and never overrides a caller who named the kind. Its runs cannot be
      // recorded complete without a message the person actually received.
      await declareDeliverableOnSchedule(taskId, judged);
    }

    // Every write to this row is done: if it moved since it was announced, the wire hears the settled row
    // now, so the last frame for this id equals the stored row. A creation that settled nothing sends
    // nothing.
    broadcastTaskSettled(taskId, announced);

    const parts = [
      `[OK] task_id=${taskId} | title=${title}`,
      ``,
      `Task created successfully.`,
    ];
    if (measureSet) parts.push(measureSet);
    if (projectId) parts.push(`Project: ${projectId}`);
    if (assignedTo) parts.push(`Assigned to: ${nameOf(assignedTo)}${args.assigned_to_group ? ` (picked from group ${String(args.assigned_to_group)})` : ''}`);
    if (priority) parts.push(`Priority: ${priority}`);
    if (waitsForStep) parts.push('It waits for the task it depends on and starts when that one is approved.');
    // A watch with no time asked for, or run by events, has no time to check: the start on its row is the engine's.
    if (scheduledStart && (!watch || (timeAsked && !dormant && watch.kind !== 'calendar'))) {
      // Echo the wall-clock (with tz and canonical UTC) and the computed next run, so a timezone mistake is
      // caught before it fires.
      const createdTask = getTask(taskId);
      for (const line of scheduleEchoLines(scheduledStart, createdTask?.nextRunAt ?? null)) {
        parts.push(line);
      }
    }
    if (watch) parts.push(`Watch: ${describeWatch(watch)}`);
    if (unreadMailboxes.length > 0) parts.push(`${unreadMailboxes.join('; ')}. A newer mail to them there was not seen.`);
    if (reads) parts.push(await firstRead(taskId));

    // Notify assigned agent about the new task (unless they created it themselves,
    // or it is not to start yet: the scheduler or the approval of the earlier step wakes it then.
    if (assignedTo && !notYet) {
      injectTaskAssignmentNotification({
        assignedAgentId: assignedTo,
        creatorAgentId: agentId,
        taskId,
        title,
        description: description ?? null,
        projectId: projectId ?? null,
        priority: priority ?? null,
      });
    }

    return parts.join('\n');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('trackerCreateTask failed', { error: msg }, agentId);
    return `Error creating task: ${msg}`;
  }
}

// Thin wrapper over trackerCreateTask for "the user asked for a reminder". With no `when`, unless it watches or repeats
// within a day, it returns ASK_USER so the agent asks; otherwise it creates a kind='reminder' task
// with the supplied schedule, which the scheduler fires with the reminder template (scheduler/runner.ts).
export async function reminderCreate(agentId: string, args: Record<string, unknown>): Promise<string> {
  const what = (args.what as string | undefined)?.trim();
  if (!what) return 'Error: `what` is required (the reminder text).';

  const when = (args.when as string | undefined)?.trim();
  if (!when && !args.watch && !underADay(args.repeat_unit)) {
    return (
      'ASK_USER: This reminder needs a time. Ask the person you are talking to when they would like to be ' +
      'reminded ("in 5 minutes", "tomorrow at 8am", "every Monday at 9am"). ' +
      'Once they answer, call get_current_time to anchor relative times and re-call ' +
      'work_open(kind="reminder") with `when` set to that time on the Mac\'s clock, "YYYY-MM-DDThh:mm" with no zone ' +
      '(with local_timezone when they named another zone). ' +
      'Do NOT create the reminder yet.'
    );
  }

  const titleSnippet = what.length > 60 ? what.slice(0, 57).trimEnd() + '…' : what;

  return trackerCreateTask(agentId, {
    title: `Reminder: ${titleSnippet}`,
    description: what,
    kind: 'reminder',
    scheduled_start: when,
    local_timezone: args.local_timezone,
    tz: args.tz,
    repeat_interval: args.repeat_interval,
    repeat_unit: args.repeat_unit,
    repeat_end_type: args.repeat_end_type,
    repeat_end_value: args.repeat_end_value,
    repeat_days_of_week: args.repeat_days_of_week,
    anchor_time: args.anchor_time,
    watch: args.watch,
    allow_duplicate: args.allow_duplicate,
  });
}

// ── trackerUpdateStatus ──

export function trackerUpdateStatus(agentId: string, args: Record<string, unknown>): string {
  try {
    const rawTaskId = args.taskId as string;
    if (!rawTaskId) return 'Error: taskId is required';

    const resolved = resolveTaskId(rawTaskId, agentId);
    if (!resolved.ok) return formatResolveError('task', rawTaskId, resolved);
    const taskId = resolved.id;

    // A weak model's word for a status maps to the canonical one; anything else is refused with guidance.
    // Finishing is not a status: it is a hand-in, routed at the tool door (`work-verbs.ts`).
    const rawStatus = args.status as string | undefined;
    let status: string | undefined = rawStatus;
    if (rawStatus !== undefined) {
      const mapped = normalizeTaskStatus(rawStatus);
      if (!mapped || TERMINAL_STATUS_WORDS.has(mapped)) {
        return `Error: "${rawStatus}" is not a status you can set. Use one of: on_deck, in_progress, paused, blocked. Finished or can't-be-done work is handed in: work_update(action="hand_in").`;
      }
      status = mapped;
    }
    // A status call carries no assignee: moving work is :reassign's, under the row-authority cause rule,
    // and the tool door refuses an assigned_to here (WORK_OP_READS); this writer never reads one.
    const priority = args.priority as string | undefined;

    if (!status && !priority) {
      return 'Error: at least one of status or priority must be provided';
    }

    { const no = taskWriteRefusal(agentId, taskId, 'change the status of'); if (no) return no; }   // only the task's holder, its creator, the PM and the main agent change it.
    // The status before this call: the no-op check below compares against it.
    const db = getDb();
    const taskRow = db.prepare(`SELECT title, repeat_interval, ${STATE_TO_STATUS_SQL('state')} as prior_status FROM work WHERE id = ?`).get(taskId) as { title: string; repeat_interval: number | null; prior_status: string } | undefined;
    const priorStatus = holdOf(taskId)?.kind ?? taskRow?.prior_status ?? null;
    const liftsOwnerHold = !!status && ownerHoldStands(taskId, false);
    if (liftsOwnerHold && !ownerAskedToLift(agentId, args.user_quote)) {
      return `Refused: ${OWNER_HOLD_REFUSAL} ${escalationPointer(agentId)}`;
    }
    const lifted = !liftsOwnerHold ? '' : status === 'paused' || status === 'blocked'
      ? '\nThis hold takes the place of the owner\'s.' : '\nThe owner\'s hold on it is lifted.';

    // Idempotency: a status call naming the status the task is already at changes nothing and says so, so
    // it is not read as real work. Only when status is the sole requested change; a call that also changes
    // priority falls through to the normal update.
    // A pause or block already standing is set again when the call brings a new time or a new reason; the owner's only
    // for a new time, on his words.
    const standing = holdOf(taskId);
    const newReason = typeof args.notes === 'string' ? args.notes.trim() : '';
    const holdAgain = !!standing && standing.kind === status
      && ((status === 'paused' && isSet(args.resume_at)) || (!liftsOwnerHold && newReason.length >= 15 && newReason !== standing.reason));

    if (
      status &&
      !priority &&
      priorStatus === status &&
      !holdAgain
    ) {
      // The status is unchanged but the call may carry a note: record it as work_note does (an observation
      // by this agent) and say so. A note is a record on the task, not progress (the PM's ladder ignores
      // it).
      const sameStatusNote = typeof args.notes === 'string' ? args.notes.trim() : '';
      if (sameStatusNote.length > 0 && !writeTaskLog({
        taskId,
        fromEntity: isPMAgent(agentId) ? 'pm' : `agent:${agentId}`,
        entryKind: 'observation',
        note: sameStatusNote,
        actionTaken: `notes attached (status already ${status})`,
      })) return NOTE_NOT_SAVED;
      return (
        `[NO-OP] task_id=${taskId} | status=${status}, already at this status, no change made` +
        `${sameStatusNote.length > 0 ? '; your note was recorded on the task' : ''}.\n\n` +
        `Task: ${taskRow?.title ?? '(unknown title)'}`
      );
    }

    const updates: Record<string, string | null> = {};
    if (status) updates.status = status;
    if (priority) updates.priority = priority;

    // 'on_deck' is reserved for tasks with a future scheduled_start (the scheduler owns the move to
    // in_progress). Explicit moves to 'on_deck' on tasks without one are refused so work is not parked
    // where nothing wakes it; the PM and the main agent may park work anywhere.
    if (status === 'on_deck' && !isPMAgent(agentId) && !isPrimaryAgent(agentId)) {
      const sched = db.prepare(
        `SELECT ${msToText('scheduled_start')} AS scheduled_start, repeat_interval, ${msToText('next_run_at')} AS next_run_at FROM work WHERE id = ?`
      ).get(taskId) as { scheduled_start: string | null; repeat_interval: number | null; next_run_at: string | null } | undefined;
      const nowMs = Date.now();
      const futureScheduledStart = !!(
        sched?.scheduled_start && new Date(normalizeDbTimestamp(sched.scheduled_start)).getTime() > nowMs
      );
      const futureNextRun = !!(
        sched?.next_run_at && new Date(normalizeDbTimestamp(sched.next_run_at)).getTime() > nowMs
      );
      const isRecurring = !!sched?.repeat_interval;
      if (!futureScheduledStart && !futureNextRun && !isRecurring) {
        return (
          `Error: status="on_deck" is reserved for tasks with a FUTURE scheduled_start ` +
          `(or a recurring schedule). This task has no future schedule, so it belongs in ` +
          `"in_progress" until you actively work it. If you want to park it for later, ` +
          `set a scheduled_start with work_update(action="edit") first, then move to on_deck. ` +
          `If you're done, hand it in with work_update(action="hand_in"). If you're waiting on the user, assign ` +
          `them the question: work_open(kind="task", assigned_to="user", title).`
        );
      }
    }

    const callerIsPM = isPMAgent(agentId);

    // Paused and blocked are holds: the task stays Working and still finishes by a hand-in.
    const hold = status === 'paused' || status === 'blocked' ? status : null;
    const holdReason = newReason || (holdAgain ? standing.reason : '');
    const resumeAt = hold !== 'paused' ? null : holdAgain && !isSet(args.resume_at) ? standing.until : modelTimeMs(args.resume_at);
    { const no = hold === 'paused' && unreadableResumeTime(args.resume_at); if (no) return no; }
    if (hold && holdReason.length < 15) {
      return `Error: status="${hold}" requires a clear reason in \`notes\` (minimum 15 characters): `
        + (hold === 'paused' ? 'name what you are waiting for (e.g. "waiting for the vendor to send the tracking number").'
          : 'name the obstacle (e.g. "need API key for service X").');
    }
    // "Pause it until Monday" on a repeating task is its schedule's pause (a hold would not stop the next
    // run); a pause with no resume time holds only the run being worked.
    if (hold === 'paused' && taskRow?.repeat_interval && isSet(args.resume_at)) {
      if (liftsOwnerHold) clearHold(taskId, agentId, args.user_quote);   // first: it empties paused_until
      const paused = trackerPauseSchedule(agentId, { taskId, resume_at: args.resume_at, reason: holdReason });
      if (priority && paused.startsWith('Schedule paused')) updateTask(taskId, { priority });
      return paused + lifted;
    }
    if (hold) {
      const held = setHold(taskId, hold, holdReason, agentId, resumeAt, args.user_quote);
      if (!held.ok) return `Refused: ${taskId} was not put on hold (${held.why}).`;
    } else if (status && status === taskRow?.prior_status) {
      clearHold(taskId, agentId);   // already there: only the hold lifts (a move lifts it in transition())
    }

    // The column patch and the state change are separate calls: setTaskStatusResult is transition() and
    // returns the gate's verdict, so a refusal can be steered on instead of read as "the task vanished".
    const { status: statusUpdate, ...columnUpdates } = updates as Record<string, unknown>;

    let task = Object.keys(columnUpdates).length > 0
      ? updateTask(taskId, columnUpdates)
      : getTask(taskId);

    if (hold) {
      if (task && !priority) broadcast({ type: 'tracker:task_updated', data: task });
      linkLaterInstruction(agentId, taskId);
      return `[OK] task_id=${taskId} | status=${task?.status ?? 'in_progress'}, ${hold}: ${holdReason}\n\n`
        + `Task held: ${taskRow?.title ?? taskId}. It is still yours: hand it in when it is finished or cannot be done.${lifted}`
        + (resumeAt ? `\nAuto-resumes: ${formatTimeForAgent(resumeAt)}` : '');
    }

    if (statusUpdate) {
      if (liftsOwnerHold) clearHold(taskId, agentId, args.user_quote);   // the move below refuses an owner-held row
      const sr = setTaskStatusResult(taskId, statusUpdate as TrackerStatus, {
        by: callerIsPM ? 'pm' : 'agent', actorId: agentId,
        reason: `work_update(action="status") -> ${String(statusUpdate)}`,
        userQuote: isPrimaryAgent(agentId) && typeof args.user_quote === 'string' ? args.user_quote : null,
      });
      if (!workSettled(sr.result)) {
        return `Refused: the status of ${taskId} did not change (${sr.result.detail}).`;
      }
      task = sr.task;
    }

    if (!task) {
      // taskId resolved above, so a null here means the task was deleted between resolve and update (or
      // between the UPDATE and the SELECT): it no longer exists, not a prefix mismatch.
      return `Error: Task ${taskId} was deleted before the update completed. It no longer exists.`;
    }

    // Write any supplied notes to task_log; tasks.notes is read-only legacy.
    const persistNotes = typeof args.notes === 'string' ? args.notes.trim() : '';
    const noteLost = !!persistNotes && !writeTaskLog({
      taskId,
      fromEntity: isPMAgent(agentId) ? 'pm' : `agent:${agentId}`,
      entryKind: 'observation',
      note: persistNotes,
      actionTaken: status ? `notes attached to status=${status}` : 'notes attached',
    });

    const parts = [
      `[OK] task_id=${task.id} | status=${task.status}`,
      ``,
      `Task updated: ${task.title}`,
    ];
    if (task.assignedTo) parts.push(`Assigned to: ${task.assignedToName ?? task.assignedTo}`);
    parts.push(`Priority: ${task.priority}`);

    linkLaterInstruction(agentId, taskId);
    return parts.join('\n') + lifted + (noteLost ? `\nThe status changed, but: ${NOTE_NOT_SAVED}` : '');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('trackerUpdateStatus failed', { error: msg }, agentId);
    return `Error updating task: ${msg}`;
  }
}

const NOTE_NOT_SAVED = 'Error: your note was NOT saved (the database did not take it). Keep the text and send it again.';

// Writes an observation entry to task_log (tasks.notes is read-only legacy).

export function trackerAddNotes(agentId: string, args: Record<string, unknown>): string {
  try {
    const rawTaskId = args.taskId as string;
    if (!rawTaskId) return 'Error: taskId is required';

    const resolved = resolveTaskId(rawTaskId, agentId);
    const project = resolved.ok ? null : resolveProjectId(rawTaskId, agentId);
    if (!resolved.ok && !project?.ok) return formatResolveError('task', rawTaskId, resolved);
    if (project?.ok && !isPMAgent(agentId) && !isPrimaryAgent(agentId)) {
      return "Refused: a project's notes are written by the project manager or the main agent.";
    }
    const taskId = resolved.ok ? resolved.id : project?.ok ? project.id : rawTaskId;

    const notes = args.notes as string;
    if (!notes) return 'Error: notes is required';

    const fromEntity = isPMAgent(agentId) ? 'pm' : `agent:${agentId}`;
    if (!writeTaskLog({ taskId, fromEntity, entryKind: 'observation', note: notes })) return NOTE_NOT_SAVED;

    linkLaterInstruction(agentId, taskId);
    return `[OK] task_id=${taskId}\n\nObservation appended to the task's audit trail.`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('trackerAddNotes failed', { error: msg }, agentId);
    return `Error adding notes: ${msg}`;
  }
}


/** When a schedule runs next (`at`) and whether it goes on (`lives`): a words watch waits with no time until its cue is
 *  pending, a calendar watch is read now, anything else follows its clock. */
function nextRunOf(row: { watch_json?: unknown; watch_seen?: unknown }, task: ScheduledTask): { at: string | null; lives: boolean } {
  const watch = row.watch_json ? parseWatch(JSON.parse(String(row.watch_json))) : null;
  const dormant = !!watch?.ok && DORMANT.has(watch.watch.kind);
  if (!task.scheduled_start || !(dormant || (watch?.ok && watch.watch.kind === 'calendar'))) {
    const at = calculateNextRun(task);
    return { at, lives: at !== null };
  }
  if (task.run_count > 0 && scheduleEnded(task)) return { at: null, lives: false };
  return { at: dormant && !seenOf(row.watch_seen).pending ? null : new Date().toISOString(), lives: true };
}

/** When a schedule fires next after an edit: its stored fields overlaid with `edited` (undefined is unchanged), counting
 *  a run in flight. A `running` or `paused` status is kept (a run's own close or a resume moves it on); else it becomes
 *  `waiting`, unpaused. */
export function nextRunAfterEdit(taskId: string, edited: Partial<ScheduledTask> = {}):
  { at: string | null; lives: boolean; task: ScheduledTask; watched: boolean; scheduledStart: string | null; repeats: boolean; alongside: { schedule_status?: 'waiting'; is_paused?: 0 } } | null {
  const row = getDb().prepare(`
    SELECT id, ${msToText('scheduled_start')} AS scheduled_start, repeat_interval, repeat_unit, repeat_end_type, repeat_end_value,
           repeat_days_of_week, anchor_local AS anchor_time, tz, is_paused, ${msToText('last_run_at')} AS last_run_at,
           ${msToText('next_run_at')} AS next_run_at, schedule_status, watch_json, watch_seen,
           attempts + EXISTS (SELECT 1 FROM work o WHERE o.parent_id = work.id AND o.kind = 'occurrence' AND o.state = 'open') AS run_count
      FROM work WHERE id = ?`).get(taskId) as (ScheduledTask & { watch_json: string | null; watch_seen: string | null }) | undefined;
  if (!row) return null;
  const task: ScheduledTask = { ...row, ...Object.fromEntries(Object.entries(edited).filter(([, v]) => v !== undefined)) };
  const keeps = row.schedule_status === 'running' || row.schedule_status === 'paused';
  return { ...nextRunOf(row, { ...task, is_paused: 0 }), task: { ...task, is_paused: 0 }, watched: !!row.watch_json, scheduledStart: task.scheduled_start, repeats: !!task.repeat_unit, alongside: keeps ? {} : { schedule_status: 'waiting', is_paused: 0 } };
}

/** Why an edit may not be saved, asked by both doors before they write: it leaves a repeat that is neither running nor
 *  paused no run at all. Times in `edited` are instants. */
export function noRunLeft(taskId: string, edited: Partial<ScheduledTask>): string | null {
  const next = nextRunAfterEdit(taskId, edited);
  return next && !next.lives && next.repeats && next.alongside.schedule_status
    ? 'This schedule has no run left (its count or end date is used up), so it would never run.' : null;
}

// Edits any structural field on a task: title, description, dependencies, step order, schedule. Status
// changes stay on trackerUpdateStatus (completion has notification and project-rollup side effects) and
// schedule pause/resume on trackerPauseSchedule / trackerResumeSchedule (they write a reason and notify the
// PM). A new tasks-table field belongs here unless setting it has a side effect beyond the row update.

/** On deck for no other reason than a step: no schedule, watch or next run, and not held. */
const waitsOnlyForSteps = (taskId: string): boolean => !!getDb().prepare(
  `SELECT 1 FROM work WHERE id = ? AND state = 'open' AND hold_kind IS NULL
      AND scheduled_start IS NULL AND next_run_at IS NULL AND watch_json IS NULL`,
).get(taskId);

export function trackerEditTask(agentId: string, args: Record<string, unknown>): string {
  try {
    const rawTaskId = args.taskId as string;
    if (!rawTaskId) return 'Error: taskId is required';

    const resolved = resolveTaskId(rawTaskId, agentId);
    if (!resolved.ok) return formatResolveError('task', rawTaskId, resolved);
    const taskId = resolved.id;

    { const no = taskWriteRefusal(agentId, taskId, 'edit'); if (no) return no; }   // editors only: holder, creator, PM, main agent.
    // A time with no zone is read on the row's own clock, or the one the person named.
    const editZone = zoneArg(args) ?? (getDb().prepare('SELECT tz FROM work WHERE id = ?').get(taskId) as { tz: string | null } | undefined)?.tz ?? undefined;

    const title = args.title as string | undefined;
    const description = args.description as string | undefined;
    const dependsOn = args.dependsOn ?? args.depends_on;
    const stepNumber = (args.stepNumber ?? args.step_number) as number | null | undefined;
    const phase = args.phase as number | null | undefined;
    const scheduledStart = (args.scheduledStart ?? args.scheduled_start) as string | null | undefined;
    const repeatInterval = (args.repeatInterval ?? args.repeat_interval) as number | null | undefined;
    const repeatUnit = (args.repeatUnit ?? args.repeat_unit) as string | null | undefined;
    const repeatEndType = (args.repeatEndType ?? args.repeat_end_type) as string | null | undefined;
    const repeatEndValue = (args.repeatEndValue ?? args.repeat_end_value) as string | null | undefined;
    const repeatDaysOfWeek = (args.repeatDaysOfWeek ?? args.repeat_days_of_week) as string | null | undefined;
    const anchorTime = (args.anchorTime ?? args.anchor_time) as string | null | undefined;
    const priority = args.priority as string | undefined;
    const notes = args.notes as string | undefined;
    const goal = args.goal as string | undefined;

    // The supplied-field check and the refusal's `Editable:` list are keyed by one declaration
    // (WORK_EDITABLE_TASK_FIELDS): keys are the advertised names, values the locals above, so this map
    // joins them.
    const editableValues: Record<string, unknown> = {
      title, description, goal, depends_on: dependsOn, step_number: stepNumber, phase,
      scheduled_start: scheduledStart, repeat_interval: repeatInterval, repeat_unit: repeatUnit,
      repeat_end_type: repeatEndType, repeat_end_value: repeatEndValue,
      repeat_days_of_week: repeatDaysOfWeek, anchor_time: anchorTime,
      priority, notes,
    };
    if (WORK_EDITABLE_TASK_FIELDS.every(f => editableValues[f] === undefined)) {
      return `Error: at least one editable field must be provided. Editable: ${WORK_EDITABLE_TASK_FIELDS.join(', ')}. (For status changes use work_update(action="status"); for assignee changes use work_update(action="reassign"); for pause/resume use work_schedule(action="pause").)`;
    }

    if (setsASchedule([scheduledStart, repeatInterval, repeatUnit, repeatEndType, repeatEndValue, repeatDaysOfWeek, anchorTime])) { const no = finishedScheduleRefusal(taskId, getTask(taskId)?.title ?? 'this task', 'changed'); if (no) return no; }
    // The schedule check runs on the values the row will hold once the edit lands; only a new anchor is read.
    const edited = { scheduled_start: scheduledStart, repeat_interval: repeatInterval, repeat_unit: repeatUnit, repeat_end_type: repeatEndType, repeat_end_value: repeatEndValue, repeat_days_of_week: repeatDaysOfWeek, anchor_time: anchorTime, local_timezone: editZone };
    const scheduleChanged = [scheduledStart, repeatInterval, repeatUnit, repeatEndType, repeatEndValue, repeatDaysOfWeek, anchorTime].some((v) => v !== undefined);
    if (scheduleChanged) {
      const current = getDb().prepare(
        `SELECT ${msToText('scheduled_start')} AS scheduled_start, repeat_interval, repeat_unit, repeat_end_type, repeat_end_value, repeat_days_of_week FROM work WHERE id = ?`,
      ).get(taskId) as Record<string, unknown> | undefined;
      const no = toolScheduleError(edited, current);
      if (no) return no;
    }

    const deps = resolveDependencies(dependsOn, agentId);
    if (!deps.ok) return deps.error;

    if (goal !== undefined) {
      const refused = standardEditRefusal(agentId, taskId, { goal });
      if (refused) return refused;
      if (!goal.trim()) return 'Error: goal cannot be empty. To edit other fields without changing goal, omit goal from the args.';
    }

    // Snapshot title/description/original_description before the update, to (a) write a task_log audit
    // entry for content edits, as goal edits get above, and (b) enforce the exact-revert guard.
    const contentSnapshot = (title !== undefined || description !== undefined)
      ? getDb().prepare('SELECT title, description, original_description FROM work WHERE id = ?')
          .get(taskId) as { title: string | null; description: string | null; original_description: string | null } | undefined
      : undefined;

    // Exact-revert guard: restoring description to a value byte-identical to the immutable
    // original_description, after a later edit moved it away, requires an explicit revert_to_original=true.
    // This blocks silently restoring a stale original over a legitimate later edit while allowing an
    // acknowledged revert.
    if (description !== undefined && description !== null && description !== '' && contentSnapshot) {
      const orig = contentSnapshot.original_description;
      const cur = contentSnapshot.description;
      const isByteIdenticalToOriginal = orig !== null && description === orig;
      const laterEditExists = cur !== orig; // current diverged from the original ask
      if (isByteIdenticalToOriginal && laterEditExists && args.revert_to_original !== true) {
        return (
          `Error: this edit restores the description to the task's ORIGINAL text byte-for-byte, over a later edit that changed it. ` +
          `That is usually an accidental revert of intended work (a stale copy overwriting the current description). ` +
          // The escape hatch is named here and is reachable: work_update declares revert_to_original and
          // the edit door forwards it. Without the flag this refusal still fires.
          `If you really mean to roll the description back, re-call with revert_to_original=true.`
        );
      }
    }

    // Read before the save: only an edit of the steps can end a wait for a step.
    const waitedOn = dependsOn === undefined ? [] : unmetSteps(getTask(taskId)?.dependsOn ?? []);

    const updates: Parameters<typeof updateTask>[1] = {};
    if (title !== undefined) {
      if (!title.trim()) return 'Error: title cannot be empty';
      updates.title = title.trim();
    }
    if (description !== undefined) {
      updates.description = description === '' ? null : description;
    }
    if (dependsOn !== undefined) updates.dependsOn = deps.ids;
    if (stepNumber !== undefined) updates.stepNumber = stepNumber;
    if (phase !== undefined) updates.phase = phase;
    const isoOf = (t: string | null): string | null => (t ? modelTimeIso(t, editZone) : null);
    if (scheduledStart !== undefined) {
      updates.scheduledStart = isoOf(scheduledStart);
      // A moved start moves the anchor too (create does the same): the old anchor would keep the old time
      // of day and could put the next run before the new start. An explicit anchor_time below wins.
      if (scheduledStart && anchorTime === undefined) updates.anchorTime = updates.scheduledStart;
    }
    if (repeatInterval !== undefined) updates.repeatInterval = repeatInterval;
    if (repeatUnit !== undefined) updates.repeatUnit = repeatUnit;
    if (repeatEndType !== undefined) updates.repeatEndType = repeatEndType;
    if (repeatEndValue !== undefined) updates.repeatEndValue = repeatEndValue;
    if (repeatDaysOfWeek !== undefined) updates.repeatDaysOfWeek = repeatDaysOfWeek;
    if (anchorTime !== undefined) updates.anchorTime = isoOf(anchorTime);
    if (priority !== undefined) updates.priority = priority;
    if (notes !== undefined) updates.notes = notes;

    const noRun = scheduleChanged ? noRunLeft(taskId, {
      scheduled_start: updates.scheduledStart, anchor_time: updates.anchorTime, repeat_interval: repeatInterval, repeat_unit: repeatUnit,
      repeat_end_type: repeatEndType, repeat_end_value: repeatEndValue, repeat_days_of_week: repeatDaysOfWeek,
      tz: scheduledStart || anchorTime ? editZone : undefined,
    }) : null;
    if (noRun) return `Error: ${noRun} Nothing was saved.`;

    // Goal edits are special: PM watches for goalpost-narrowing, so both old and new are logged with a
    // diff. Written after every refusal above, so a refused edit changes nothing.
    if (goal !== undefined) {
      const goalTrimmed = goal.trim();
      const priorGoal = getDb().prepare(`SELECT goal FROM work WHERE id = ?`).get(taskId) as { goal: string | null } | undefined;
      const wrote = patchWork(taskId, { goal: goalTrimmed });
      if (wrote.kind !== 'applied' && wrote.kind !== 'no_change') return `Error: the goal could not be saved (${wrote.detail}). Nothing was changed.`;
      writeTaskLog({
        taskId,
        fromEntity: isPMAgent(agentId) ? 'pm' : `agent:${agentId}`,
        entryKind: 'observation',
        actionTaken: 'goal_edited',
        note: `BEFORE: ${priorGoal?.goal ?? '(none)'} -- AFTER: ${goalTrimmed}`,
      });
    }

    // A goal-only edit already wrote its change (through the attribute door, with its own observation), so
    // `updates` is empty. updateTask() reports an empty patch like a vanished row, so read the row back
    // instead; "deleted" stays reserved for a row truly gone.
    const task = Object.keys(updates).length === 0 ? getTask(taskId) : updateTask(taskId, updates);
    if (!task) {
      return `Error: Task ${taskId} was deleted before the update completed. It no longer exists.`;
    }
    writeTaskLog({ taskId, fromEntity: isPMAgent(agentId) ? 'pm' : `agent:${agentId}`, entryKind: 'evidence', actionTaken: 'edited', reason: 'the task was edited' });   // an edit is movement

    // Audit title/description content edits in task_log with a before/after trail, as goal edits get above.
    if (contentSnapshot) {
      const contentEditor = isPMAgent(agentId) ? 'pm' : `agent:${agentId}`;
      if (title !== undefined && title.trim() !== (contentSnapshot.title ?? '')) {
        writeTaskLog({
          taskId,
          fromEntity: contentEditor,
          entryKind: 'observation',
          actionTaken: 'title_edited',
          note: `BEFORE: ${contentSnapshot.title ?? '(none)'} -- AFTER: ${title.trim()}`,
        });
      }
      if (description !== undefined) {
        const newDesc = description === '' ? null : description;
        if (newDesc !== (contentSnapshot.description ?? null)) {
          writeTaskLog({
            taskId,
            fromEntity: contentEditor,
            entryKind: 'observation',
            actionTaken: args.revert_to_original === true ? 'description_edited (revert_to_original)' : 'description_edited',
            note: `BEFORE: ${contentSnapshot.description ?? '(none)'} -- AFTER: ${newDesc ?? '(cleared)'}`,
          });
        }
      }
    }

    // If any schedule field changed, recompute next_run_at so the scheduler follows the edit instead of the
    // old cadence.
    // Record the zone the new time was resolved in BEFORE the recompute, so the recompute's own
    // read of `tz` already sees it (the create door does the same).
    if (zoneArg(args) && (scheduledStart || anchorTime)) {
      noteUnsettled(patchWork(taskId, { tz: zoneArg(args) }, { touch: false }), 'trackerEditTask: schedule zone recorded', { taskId });
    }
    if (scheduleChanged) {
      try {
        // With no future run (a completed or one-time task that already fired) the status stays as it was.
        const next = nextRunAfterEdit(taskId);
        if (next?.lives) {
          noteUnsettled(setNextRun(taskId, {
            at: tsToMs(next.at), alongside: next.alongside,
            reason: 'a schedule field was edited, so the next fire time was recomputed',
          }), 'trackerEditTask: next run recomputed', { taskId });
        } else if (next && (next.scheduledStart === null || next.repeats)) {
          noteUnsettled(setNextRun(taskId, {
            at: null, alongside: next.scheduledStart === null ? { schedule_status: 'idle' } : {},
            reason: 'the schedule was cleared, or a running or paused one has no run left, so there is no next fire time',
          }), 'trackerEditTask: schedule cleared', { taskId });
        }
      } catch (recalcErr) {
        // Non-fatal: the row update succeeded and only the recompute failed, so log it and keep the edit.
        logger.warn('trackerEditTask: schedule recompute failed', {
          taskId,
          error: recalcErr instanceof Error ? recalcErr.message : String(recalcErr),
        }, agentId);
      }
    }

    const started = waitedOn.length > 0 && waitsOnlyForSteps(taskId) && unmetSteps(deps.ids).length === 0
      && startWaitingTask(taskId, 'the steps it waited for were taken off it', 'It no longer waits on an unfinished step.', waitedOn);

    const changed: string[] = [];
    for (const k of Object.keys(updates)) changed.push(k);
    // The goal was written above with its own observation, so `updates` never names it; name it on the
    // reply.
    if (changed.length === 0 && goal !== undefined) changed.push('goal');

    const editParts = [
      `[OK] task_id=${task.id}`,
      ``,
      `Task updated: ${task.title}`,
      `Fields changed: ${changed.join(', ')}`,
    ];
    // If the schedule changed, echo the wall-clock anchor and next run so a timezone mistake is caught
    // before the next fire.
    if (scheduleChanged) {
      const fresh = getTask(taskId);
      const paused = fresh?.scheduleStatus === 'paused';
      // The start on a watching row is the engine's unless this edit gave a time.
      if (!fresh?.watch || isSet(scheduledStart) || isSet(anchorTime)) {
        editParts.push(...scheduleEchoLines(fresh?.scheduledStart ?? null, paused ? null : fresh?.nextRunAt ?? null));
      }
      if (paused) editParts.push('The schedule is paused: nothing runs until it is resumed (work_schedule action="resume").');
    }
    if (started) editParts.push('It no longer waits for a step: it is in progress and its holder is woken to start it.');
    linkLaterInstruction(agentId, taskId);
    return editParts.join('\n');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('trackerEditTask failed', { error: msg }, agentId);
    return `Error editing task: ${msg}`;
  }
}

// A rejection must be visible wherever the row is. `list` and `get` print the row's own recorded words (the
// hold's reason, the newest send-back ruling), truncated: the engine authors no sentence about the work and
// classifies no prose. Both are tool-result text, outside any prompt surface, so they move no cached prefix
// bytes.

/** The row's own words, flattened to one line and cut with a `...` marker. */
function recordedClause(text: string | null | undefined, max: number): string | null {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  return flat.length > max ? `${flat.slice(0, max).trimEnd()}...` : flat;
}

/** (a) Why a held row is held: the hold's own reason. */
function recordedStopReason(taskId: string): string | null {
  const hold = holdOf(taskId);
  const clause = recordedClause(hold?.reason, 140);
  return hold && clause ? `      ^ ${hold.kind}: ${clause}` : null;
}

/** (b) The newest decision, shown while it is a send-back: the worker reads why its hand-in came back. */
function lastPMRulingLine(taskId: string): string | null {
  const e = getDb().prepare(
    "SELECT payload FROM work_events WHERE work_id = ? AND kind = 'decided' ORDER BY id DESC LIMIT 1",
  ).get(taskId) as { payload: string } | undefined;
  const d = e ? JSON.parse(e.payload) as { verdict?: string; reason?: string } : null;
  const clause = d?.verdict === 'send_back' ? recordedClause(d.reason, 300) : null;
  return clause ? `Last decision: SENT BACK, ${clause}` : null;
}


export function trackerGetStatus(agentId: string, args: Record<string, unknown>): string {
  try {
    const rawTaskId = args.taskId as string | undefined;
    const rawProjectId = args.projectId as string | undefined;

    // The dispatcher in agent/tools/cat/tracker.ts passes the same input as both taskId and projectId so
    // either side can succeed: resolve the task first, then fall through to the project without surfacing
    // the task's not_found.
    if (rawTaskId) {
      const taskResolved = resolveTaskId(rawTaskId, agentId);
      if (taskResolved.ok) {
        const task = getTask(taskResolved.id);
        if (!task) return `Error: Task ${taskResolved.id} was deleted before it could be read.`;

        const parts = [
          `[OK] task_id=${task.id} | status=${task.status} | priority=${task.priority}`,
          ``,
          `Task: ${task.title}`,
        ];
        if (task.projectId) {
          const statusDb = getDb();
          const proj = statusDb.prepare('SELECT title FROM work WHERE id = ?').get(task.projectId) as { title: string } | undefined;
          parts.push(`Project: ${proj?.title ?? task.projectId}`);
        }
        if (task.assignedTo) parts.push(`Assigned to: ${task.assignedToName ?? task.assignedTo}`);
        if (task.hold) parts.push(`${task.hold === 'paused' ? 'Paused' : 'Blocked'}: ${task.holdReason ?? ''}`);
        // The origin chain, in the agent's own view, so it can connect a task to its conversation and
        // prompt.
        {
          const origin = findTaskOriginChain(task.id);
          if (origin) parts.push(`Origin: ${renderTaskOriginChain(origin)}`);
        }
        if (task.description) parts.push(`Description: ${task.description}`);
        if (task.stepNumber !== null) parts.push(`Step: ${task.stepNumber}${task.totalSteps ? ` of ${task.totalSteps}` : ''}`);
        if (task.dependsOn.length > 0) {
          const depNames = task.dependsOn.map(depId => {
            const dep = getTask(depId);
            return dep ? dep.title : depId;
          });
          parts.push(`Depends on: ${depNames.join(', ')}`);
        }
        // Surface the schedule so the description's prose time and the actual anchor are visible side by
        // side (wall-clock plus UTC, so the time cannot be misread).
        if (task.scheduleStatus && task.scheduleStatus !== 'unscheduled') {
          const cadence = task.repeatInterval && task.repeatUnit
            ? `every ${task.repeatInterval} ${task.repeatUnit}`
            : 'one-time';
          parts.push(`Schedule: ${cadence} | status=${task.scheduleStatus}${task.isPaused ? ' (paused)' : ''}`);
          if (task.scheduledStart) parts.push(`  Anchor: ${formatTimeForAgent(task.scheduledStart)}`);
          parts.push(`  Next run: ${task.nextRunAt ? formatTimeForAgent(task.nextRunAt) : 'none scheduled'}`);
          if (task.runCount) parts.push(`  Runs completed: ${task.runCount}`);
        }
        if (task.notes) parts.push(`\nNotes:\n${task.notes}`);
        parts.push(`Created: ${task.createdAt}`);
        parts.push(`Updated: ${task.updatedAt}`);
        if (task.completedAt) parts.push(`Completed: ${task.completedAt}`);
        // Render the task's stamps (engine-observed state) plus live step facts; the delivery-evidence
        // join backfills rows that predate the stamp columns.
        {
          const st = getTaskStampFields(task.id);
          if (st) {
            const steps = renderStepFacts(st);
            parts.push(`State: ${renderTaskStamps(st)}${steps ? ` | ${steps}` : ''}`);
          }
        }
        // The adjudication belongs beside the state: they answer the same question.
        {
          const ruling = lastPMRulingLine(task.id);
          if (ruling) parts.push(ruling);
        }
        if (task.status === 'in_progress') {
          // Only what the engine can count (`engineProofLine`), never a bare reply: it may be the start ack.
          const evLine = engineProofLine(task.id);
          if (evLine) {
            parts.push(
              // Facts only, no close-coaching.
              `\n[ENGINE RECORD: this task's work appears ALREADY DELIVERED, ${evLine}. ` +
              `Do NOT redo or re-deliver what was already delivered.]`
            );
          }
        }

        return taskReadWithNotes(task.id, agentId, parts.join('\n'), args.offset);   // the task's own notes close the page
      }
      if (!rawProjectId) {
        return formatResolveError('task', rawTaskId, taskResolved);
      }
    }

    if (rawProjectId) {
      const projectResolved = resolveProjectId(rawProjectId, agentId);
      if (!projectResolved.ok) {
        return formatResolveError('project', rawProjectId, projectResolved);
      }
      const project = getProject(projectResolved.id);
      if (!project) return `Error: Project ${projectResolved.id} was deleted before it could be read.`;

      const parts = [
        `[OK] project_id=${project.id} | status=${project.status} | phase=${project.currentPhase}/${project.phaseCount}`,
        ``,
        `Project: ${project.title}`,
        `Level: ${project.level}`,
        ...((p) => (p ? ['', renderPlan(p)] : []))(planOfProject(project.id)),
        '',
        `Task Summary:`,
        `  On Deck: ${project.taskCounts.pending}`,
        `  In Progress: ${project.tasks.filter((x) => x.status === 'in_progress' && !x.hold).length}`,
        `  Handed in: ${project.taskCounts.handedIn}`,
        `  Sent back: ${project.taskCounts.sentBack}`,
        `  Complete: ${project.taskCounts.complete}`,
        `  Paused: ${project.tasks.filter((x) => x.hold === 'paused').length}`,
        `  Blocked: ${project.taskCounts.blocked}`,
        `  Fallen: ${project.taskCounts.failed}`,
        `  Cancelled: ${project.taskCounts.cancelled}`,
      ];

      if (project.tasks.length > 0) {
        parts.push('');
        parts.push('Tasks:');
        for (const task of project.tasks) {
          const assignee = task.assignedTo ? ` [${task.assignedTo}]` : '';
          const step = task.stepNumber !== null ? `#${task.stepNumber} ` : '';
          parts.push(`  ${step}[${task.hold ?? task.status}] ${task.title}${assignee} (${task.priority})`);
        }
      }

      return parts.join('\n');
    }

    return 'Error: either taskId or projectId is required';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('trackerGetStatus failed', { error: msg }, agentId);
    return `Error getting status: ${msg}`;
  }
}


export function trackerListActive(agentId: string, args: Record<string, unknown>): string {
  try {
    const scope = args.scope as 'tasks' | 'projects' | 'all' | undefined ?? 'all';
    const filterAssignedTo = args.assignedTo as string | undefined;
    const filterStatus = args.status as string | undefined;
    // The tracker layer takes the declared `filter` enum value rather than a private boolean, so one
    // vocabulary runs from the wire to the query and no handler reads a parameter no tool declares.
    const overdue = args.filter === 'overdue';
    const verbose = args.verbose as boolean | undefined;
    const parts: string[] = [];
    let totalShown = 0;

    const taskRow = (t: { id: string; title: string; assignedTo: string | null; assignedToName: string | null; priority: string; description: string | null }) => {
      const assignee = t.assignedTo ? ` [${t.assignedToName ?? t.assignedTo}]` : ' [unassigned]';
      const head = `  [${t.id.slice(0, 8)}] ${t.title}${assignee} (${t.priority})`;
      if (verbose && t.description) {
        const desc = t.description.length > 200 ? t.description.slice(0, 200) + '...' : t.description;
        return `${head}\n    → ${desc}`;
      }
      return head;
    };

    // A stopped row states why in its own recorded words; a title-only row reads as "still on the board,
    // nothing to say".
    const stoppedRows = (rows: Array<Parameters<typeof taskRow>[0]>): string[] =>
      rows.flatMap((t) => {
        const why = recordedStopReason(t.id);
        return why ? [taskRow(t), why] : [taskRow(t)];
      });

    if (scope === 'projects' || scope === 'all') {
      const projects = listProjects({ live: true });
      if (projects.length > 0) {
        parts.push(`Active Projects (${projects.length}):`);
        for (const p of projects) {
          parts.push(`  [${p.id.slice(0, 8)}] ${p.title} (phase ${p.currentPhase}/${p.phaseCount})${p.status === 'active' ? '' : ` [${p.status.replace('_', ' ')}]`}`);
        }
        totalShown += projects.length;
      } else {
        parts.push('No active projects.');
      }
    }

    if (scope === 'tasks' || scope === 'all') {
      // filter:"overdue" lists dueScope()'s set (the declaration the scheduler's due query also answers
      // from); the heading names the filter so an empty answer reads as "nothing is overdue", not as an
      // ignored filter.
      if (overdue) {
        const late = listTasks({ overdue: true, assignedTo: filterAssignedTo });
        if (late.length > 0) {
          parts.push(`Overdue Tasks (${late.length}), scheduled to run, still waiting:`);
          for (const t of late) parts.push(taskRow(t as Parameters<typeof taskRow>[0]));
          totalShown += late.length;
        } else {
          parts.push('No overdue tasks: nothing scheduled has come due without firing.');
        }
      } else if (filterStatus) {
        const filtered = listTasks({ status: filterStatus, assignedTo: filterAssignedTo });
        if (filtered.length > 0) {
          parts.push(`${filterStatus.replace('_', ' ')} Tasks (${filtered.length}):`);
          // Filtering to blocked/paused renders the same rows as the sections below, so it carries the same
          // clause.
          const rows = filtered as Array<Parameters<typeof taskRow>[0]>;
          parts.push(...(filterStatus === 'blocked' || filterStatus === 'paused'
            ? stoppedRows(rows) : rows.map((t) => taskRow(t))));
          totalShown += filtered.length;
        } else {
          parts.push(`No ${filterStatus} tasks.`);
        }
      } else {
        const taskFilter = filterAssignedTo ? { assignedTo: filterAssignedTo } : undefined;
        const inProgress = listTasks({ status: 'in_progress', ...taskFilter }).filter((t) => !t.hold);
        const pending = listTasks({ status: 'on_deck', ...taskFilter }).filter((t) => !t.hold);
        const blocked = listTasks({ status: 'blocked', ...taskFilter });

        if (inProgress.length > 0) {
          parts.push('');
          parts.push(`In Progress Tasks (${inProgress.length}):`);
          for (const t of inProgress) {
            parts.push(taskRow(t as Parameters<typeof taskRow>[0]));
            // Origin and stamps in-band on every list read, so the agent connects the task to its
            // conversation and knows its state without guessing.
            const tid = (t as { id: string }).id;
            const origin = findTaskOriginChain(tid);
            if (origin) parts.push(`      ^ origin: ${renderTaskOriginChain(origin)}`);
            const st = getTaskStampFields(tid);
            if (st) {
              const steps = renderStepFacts(st);
              parts.push(`      ^ state: ${renderTaskStamps(st)}${steps ? ` | ${steps}` : ''}`);
            }
            {
              const rec = engineProofLine(tid);
              if (rec) {
                parts.push(`      ^ ENGINE RECORD: appears already delivered (${rec}); do not redo it.`);
              }
            }
          }
          totalShown += inProgress.length;
        }
        if (pending.length > 0) {
          parts.push('');
          parts.push(`On Deck Tasks (${pending.length}):`);
          for (const t of pending.slice(0, 10)) parts.push(taskRow(t as Parameters<typeof taskRow>[0]));
          if (pending.length > 10) parts.push(`  ... and ${pending.length - 10} more`);
          totalShown += Math.min(pending.length, 10);
        }
        if (blocked.length > 0) {
          parts.push('');
          parts.push(`Blocked Tasks (${blocked.length}):`);
          parts.push(...stoppedRows(blocked as Array<Parameters<typeof taskRow>[0]>));
          totalShown += blocked.length;
        }

        const paused = listTasks({ status: 'paused', ...taskFilter });
        if (paused.length > 0) {
          parts.push('');
          parts.push(`Paused Tasks (${paused.length}):`);
          parts.push(...stoppedRows(paused as Array<Parameters<typeof taskRow>[0]>));
          totalShown += paused.length;
        }

        const handedIn = listTasks({ status: 'handed_in', ...taskFilter });
        if (handedIn.length > 0) {
          parts.push('');
          parts.push(`Handed In, waiting for a decision (${handedIn.length}):`);
          for (const t of handedIn) parts.push(taskRow(t as Parameters<typeof taskRow>[0]));
          totalShown += handedIn.length;
        }

        if ([inProgress, pending, blocked, paused, handedIn].every((l) => l.length === 0)) {
          parts.push('');
          parts.push('No active tasks.');
        }
      }
    }

    // This tool lists tasks and projects, not commitments, so an empty board must not read as "nothing
    // owed": one line from the reader that owns that question (work/obligation-memory.ts). A return value,
    // so it moves no cached prefix bytes.
    const commitmentPosition = commitmentPositionLine(agentId);
    if (commitmentPosition) {
      parts.push('');
      parts.push(commitmentPosition);
    }

    if (totalShown > 0) {
      parts.push('');
      if (verbose) {
        parts.push('Tip: work_update(action="get", id="<task_id>") for notes, depends_on, schedule, and full description.');
      } else {
        parts.push(`${compactCountNote(totalShown, 'task/project row')}. For full detail on one: work_update(action="get", id=<task_or_project_id>). For descriptions on every result: re-call work_update(action="list") with verbose=true.`);
      }
    }

    // Decision-moment pointer: this door answers "what is open right now", not "what happened over a
    // window". It rides here unconditionally, including the empty board (an empty now reads as an empty
    // day), and as a return value it moves no cached prefix bytes.
    parts.push('');
    parts.push(ACTIVITY_POINTER);

    return parts.join('\n');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('trackerListActive failed', { error: msg }, agentId);
    return `Error listing active items: ${msg}`;
  }
}

// trackerActivity: the window's own ledger, a read-only extension of the tracker door. "What is open"
// (list) and "what changed over a window" are different quantities; this answers the second from
// timestamped ledgers that already exist (work.opened_at/closed_at, work_events, adjudications,
// deliveries). It adds no table, column, event kind or write path.
//
// Counts come first and complete; notable rows are titled and the rest counted behind an elision line that
// restates the whole number, so the report never silently truncates. `hours` is declared on work_update and
// forwarded through activityWindowStart; the output states the window it actually measured. Tool-result
// lane, engine-authored, agent-facing, never injected into a prompt: every line is a count or a stored
// title.

/** The list door's decision-moment pointer at the tracker's other read. One sentence,
 *  exported so the test that pins "the list is otherwise byte-identical" can subtract it. */
export const ACTIVITY_POINTER =
  'For what CHANGED over a window rather than what is open right now (rows opened and '
  + 'closed, schedules that fired, what reached a person), call work_update(action="activity"). '
  + 'This list is a snapshot of the present and carries no history.';

/** How many rows the report titles before it starts counting instead. */
const ACTIVITY_ROW_CAP = 8;

interface ActivityRow {
  id: string;
  kind: string;
  title: string | null;
  state: string;
  opened_at: number;
  closed_at: number | null;
}

/** Local midnight in the box's own zone, as epoch ms, using the scheduler's zone rules. */
function localMidnightMs(nowMs: number): number {
  const tz = getBoxTimeZone();
  const w = instantToWall(nowMs, tz);
  return wallToInstant({ year: w.year, month: w.month, day: w.day, hour: 0, minute: 0, second: 0 }, tz).getTime();
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The id as something the agent can pass back to `action="get"`. The list door slices 8 characters, but
 * this door also reports namespaced rows (`ask:<uuid>`, `piece:ask:...`) whose 8-character prefix resolves
 * to nothing, so those print in full.
 */
const activityRowId = (id: string): string => (id.includes(':') ? id : id.slice(0, 8));

/**
 * The wire's `hours` as the report's window start, or `undefined` for the default window. Every unusable
 * value resolves to the default (the report states the window it measured on its first line). The only
 * bound is that a window cannot begin before the epoch; nothing caps how far back a legitimate question may
 * look.
 */
export function activityWindowStart(hours: unknown, nowMs: number = Date.now()): number | undefined {
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours <= 0) return undefined;
  const start = nowMs - hours * 3_600_000;
  return start >= 0 ? start : undefined;
}

/**
 * The window's own ledger, rendered. `sinceMs` defaults to local midnight; the wire's own window arrives
 * through `activityWindowStart`.
 */
export function trackerActivity(
  agentId: string,
  args: Record<string, unknown>,
  sinceMs?: number,
): string {
  try {
    const db = getDb();
    const nowMs = Date.now();
    const { forPerson, own } = activityScope(agentId, turnContext(agentId)?.turnNumber);   // see work/peer-origin.ts
    const since = sinceMs ?? localMidnightMs(nowMs);
    const verbose = args.verbose === true;
    const rowCap = verbose ? ACTIVITY_ROW_CAP * 3 : ACTIVITY_ROW_CAP;

    const windowLabel = sinceMs === undefined
      ? `since local midnight (${formatTimeForAgent(new Date(since))})`
      : `since ${formatTimeForAgent(new Date(since))}`;

    // ── OPENED, by kind ──
    const openedRows = db.prepare(
      `SELECT kind, COUNT(*) AS n FROM work
        WHERE agent_id = ? AND opened_at >= ? AND opened_at <= ?${own('work')}
        GROUP BY kind ORDER BY n DESC, kind ASC`,
    ).all(agentId, since, nowMs) as Array<{ kind: string; n: number }>;
    const openedTotal = openedRows.reduce((a, r) => a + r.n, 0);

    // ── CLOSED, by terminal outcome. The spine's own CHECK makes `closed_at` and a terminal
    //    state one fact, so this cannot count a row that did not actually finish. ──
    const closedRows = db.prepare(
      `SELECT state, COUNT(*) AS n FROM work
        WHERE agent_id = ? AND closed_at IS NOT NULL AND closed_at >= ? AND closed_at <= ?${own('work')}
        GROUP BY state ORDER BY n DESC, state ASC`,
    ).all(agentId, since, nowMs) as Array<{ state: string; n: number }>;
    const closedTotal = closedRows.reduce((a, r) => a + r.n, 0);

    // ── SCHEDULED RUNS THAT FIRED. ──
    const fired = (db.prepare(
      `SELECT COUNT(*) AS n FROM work_events e JOIN work w ON w.id = e.work_id
        WHERE w.agent_id = ? AND e.kind IN ('occurrence_fired','occurrence_released')
          AND e.created_at >= ? AND e.created_at <= ?${own('w')}`,
    ).get(agentId, since, nowMs) as { n: number }).n;

    // ── PM RULINGS in the window, from the adjudication rows themselves. ──
    const rulings = db.prepare(
      `SELECT a.verdict AS verdict, COUNT(*) AS n FROM adjudications a JOIN work w ON w.id = a.work_id
        WHERE w.agent_id = ? AND a.created_at >= ? AND a.created_at <= ?${own('w')}
        GROUP BY a.verdict ORDER BY a.verdict ASC`,
    ).all(agentId, since, nowMs) as Array<{ verdict: string; n: number }>;

    // ── WHAT REACHED A PERSON. Three narrowings, each load-bearing:
    //    • `outcome = 'delivered'`: the ledger also carries failed, suppressed, held and owner_closed rows,
    //      and counting those would report attempts and the owner's own close receipt as reaching them.
    //    • `channel <> 'a2a'`: a peer agent is not a person. ──
    const sinceText = sqlTime(since);
    const deliveries = db.prepare(
      `SELECT channel, COUNT(*) AS n FROM deliveries
        WHERE agent_id = ? AND outcome = 'delivered' AND channel <> 'a2a' AND created_at >= ?
        GROUP BY channel ORDER BY n DESC, channel ASC`,
    ).all(agentId, sinceText) as Array<{ channel: string; n: number }>;
    const deliveredTotal = deliveries.reduce((a, r) => a + r.n, 0);

    const parts: string[] = [];
    parts.push(`Activity ${windowLabel}: the work ledger's own record, every kind of row on your board (asks, tasks, projects, commitments, scheduled occurrences).`);
    if (forPerson) parts.push(PEER_WORK_NOTE);
    parts.push('');

    if (openedTotal === 0 && closedTotal === 0 && fired === 0 && deliveredTotal === 0) {
      parts.push(
        `For this window nothing is recorded: 0 rows opened, 0 rows closed, 0 scheduled runs fired, `
        + `0 deliveries reached anyone. That is the ledger's complete answer for the window, not a sample of it.`,
      );
      parts.push('');
      parts.push('For what is open RIGHT NOW (which this does not report): work_update(action="list").');
      return parts.join('\n');
    }

    parts.push(openedTotal === 0
      ? 'Opened (0): nothing was opened in this window.'
      : `Opened (${openedTotal}): ${openedRows.map((r) => plural(r.n, r.kind)).join(', ')}`);
    parts.push(closedTotal === 0
      ? 'Closed (0): nothing reached a terminal state in this window.'
      : `Closed (${closedTotal}): ${closedRows.map((r) => `${r.n} ${r.state}`).join(', ')}`);
    parts.push(`Scheduled runs fired: ${fired}`);
    if (rulings.length > 0) {
      parts.push(`PM rulings: ${rulings.map((r) => `${r.n} ${r.verdict}`).join(', ')}`);
    }
    parts.push(deliveredTotal === 0
      ? 'Delivered to people (0): nothing you sent reached a person in this window.'
      : `Delivered to people (${deliveredTotal}): ${deliveries.map((d) => `${d.channel} ${d.n}`).join(', ')}`);

    // ── THE ROWS THEMSELVES, newest movement first, capped and counted. ──
    const rows = db.prepare(
      `SELECT id, kind, title, state, opened_at, closed_at FROM work
        WHERE agent_id = ?
          AND ((opened_at >= ? AND opened_at <= ?) OR (closed_at IS NOT NULL AND closed_at >= ? AND closed_at <= ?))${own('work')}
        ORDER BY COALESCE(closed_at, opened_at) DESC, id ASC
        LIMIT ?`,
    ).all(agentId, since, nowMs, since, nowMs, rowCap) as ActivityRow[];
    const touched = (db.prepare(
      `SELECT COUNT(*) AS n FROM work
        WHERE agent_id = ?
          AND ((opened_at >= ? AND opened_at <= ?) OR (closed_at IS NOT NULL AND closed_at >= ? AND closed_at <= ?))${own('work')}`,
    ).get(agentId, since, nowMs, since, nowMs, ) as { n: number }).n;

    if (rows.length > 0) {
      parts.push('');
      parts.push(`Rows that moved (${rows.length} of ${touched} listed, most recent movement first):`);
      for (const r of rows) {
        const title = r.title && r.title.trim() ? r.title.trim() : '(no title)';
        const opened = r.opened_at >= since ? 'opened' : 'opened before this window';
        const closed = r.closed_at !== null && r.closed_at >= since ? `, ${r.state}` : '';
        parts.push(`  [${activityRowId(r.id)}] ${r.kind}: ${title}, ${opened}${closed}`);
      }
      const hidden = touched - rows.length;
      if (hidden > 0) {
        // The elision is never silent: the number above is the complete figure, and this says which part is
        // listed.
        parts.push(`  … and ${plural(hidden, 'more row')} not listed here: the ${touched} above is the complete number for this window${verbose ? '' : ' (re-call with verbose=true for more rows)'}.`);
      }
    }

    parts.push('');
    parts.push('These counts are complete for the window stated above; rows not listed are counted, not missing. For what is open RIGHT NOW (which this does not report): work_update(action="list").');
    return parts.join('\n');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('trackerActivity failed', { error: msg }, agentId);
    return `Error reading activity: ${msg}`;
  }
}


// Renames or re-describes a project, so the PM agent can rename a project the engine opened.

export function trackerEditProject(agentId: string, args: Record<string, unknown>): string {
  const rawProjectId = (args.project_id ?? args.projectId) as string | undefined;
  if (!rawProjectId) return 'Error: project_id is required.';

  const resolved = resolveProjectId(rawProjectId, agentId);
  if (!resolved.ok) return formatResolveError('project', rawProjectId, resolved);
  const projectId = resolved.id;

  { const no = taskWriteRefusal(agentId, projectId, 'edit'); if (no) return no; }   // the same editors as a task.
  const title = args.title as string | undefined;
  const description = args.description as string | null | undefined;

  if (title === undefined && description === undefined) {
    return 'Error: at least one of title or description must be provided.';
  }

  const project = getProject(projectId);
  if (!project) return `Error: Project ${projectId} was deleted before edit could be applied.`;

  const updates: Parameters<typeof updateProject>[1] = {};
  if (title !== undefined) {
    const trimmed = title.trim();
    if (trimmed.length === 0) return 'Error: title cannot be empty.';
    updates.title = trimmed.slice(0, 200);
  }
  if (description !== undefined) {
    const next = description === null || description === '' ? null : String(description);
    // No marker-preservation guard is needed: the engine-opened fact lives in root_kind, stamped at
    // creation and on no tool surface, so no description rewrite can strip it.
    updates.description = next;
  }

  try {
    updateProject(projectId, updates);
    const fields = Object.keys(updates).join(', ');
    return `[OK] project_id=${projectId}\n\nProject updated. Fields changed: ${fields}.`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('trackerEditProject failed', { projectId, error: msg }, agentId);
    return `Error editing project: ${msg}`;
  }
}

// Closes a whole project and every open task on it in one call (abandoned, duplicate or rescoped project),
// so agents do not strand tasks in on_deck or loop work_update(action="status") task by task.

const REDRIVE_LATER = ' The directive could not be delivered (it is logged on the task), so the worker was not told; as after any retask, unless the worker moves the task the owner is asked about it next.';

// PM or main agent: an open task's worker is told to redo it with a directive (at least 30 characters). Refused on a
// handed-in one (that is decided instead) and one with no worker. Moves the task to in_progress
// or on_deck through `transition()`, logs the directive on its trail, and wakes the worker with it, owing no reply.

export async function trackerRetask(
  pmAgentId: string,
  args: { task_id: string; directive: string; target_status?: string; user_quote?: unknown },
): Promise<string> {
  const rawTaskId = args.task_id;
  if (!rawTaskId) return 'Error: task_id is required.';
  const isPM = isPMAgent(pmAgentId);
  const sender = isPM ? 'PM' : 'main agent';

  const directive = (args.directive ?? '').trim();
  if (directive.length < 30) {
    return 'Error: directive must be at least 30 characters. Tell the agent concretely what they did wrong and what to do instead (e.g. "you posted the brief in chat but the task specifies email delivery; please call send_email with the same content to user@example.com").';
  }

  const resolved = resolveTaskId(rawTaskId, pmAgentId);
  if (!resolved.ok) return formatResolveError('task', rawTaskId, resolved);
  const taskId = resolved.id;

  const db = getDb();
  const task = db.prepare(
    `SELECT w.id AS id, w.title AS title, w.state AS state, ${STATE_TO_STATUS_SQL('w.state')} AS status,
            w.agent_id AS assigned_to, w.goal AS goal
       FROM work w WHERE ${taskScope('w')} AND w.id = ?`,
  ).get(taskId) as { id: string; title: string; state: string; status: string; assigned_to: string; goal: string | null } | undefined;

  if (!task) return `Error: task ${taskId} not found.`;
  if (task.state === 'handed_in') {   // delivered work is decided, never regenerated over
    return `Error: task "${task.title}" (${taskId.slice(0, 8)}) is handed in and waits for a decision. Decide it instead: open its proof, then work_validate(action="decide", task_id="${taskId}", verdict="approve" or "send_back", reason).`;
  }

  const targetStatus = args.target_status ?? 'in_progress';
  const ALLOWED_TARGETS = new Set(['in_progress', 'on_deck']);
  if (!ALLOWED_TARGETS.has(targetStatus)) {
    return `Error: target_status="${targetStatus}" is not allowed for retask. Use 'in_progress' (default) or 'on_deck'.`;
  }

  const notAsked = await ownerHoldRefusal(pmAgentId, taskId, args.user_quote);
  if (notAsked) return `Refused: ${notAsked}`;

  // A retask lifts any hold but the owner's (the sender's verdict that the wait is not real), then moves through `transition()`.
  if (!clearHold(taskId, pmAgentId, args.user_quote) && ownerHoldStands(taskId, false)) {
    return `Refused: ${OWNER_HOLD_REFUSAL} ${escalationPointer(pmAgentId)}`;
  }
  const sr = setTaskStatusResult(taskId, targetStatus as TrackerStatus, {
    by: isPM ? 'pm' : 'agent', actorId: pmAgentId,
    reason: `${sender} retask: ${directive.slice(0, 200)}`,
    userQuote: typeof args.user_quote === 'string' ? args.user_quote : null,
  });
  if (!workSettled(sr.result)) return `Refused: the status of ${taskId} did not change (${sr.result.detail}).`;
  if (!sr.task) return `Error: task ${taskId} was deleted before retask could land.`;

  const fresh = sr.task;
  const worker = fresh?.assignedTo ?? task.assigned_to;

  writeTaskLog({
    taskId,
    fromEntity: isPM ? 'pm' : `agent:${pmAgentId}`,
    entryKind: 'directive',
    fromStatus: task.status,
    toStatus: targetStatus,
    actionTaken: 'work_validate(action="retask")',
    reason: directive,
  });

  // Deliver the directive to the assigned agent as an engine event plus a wake; the status has already
  // moved, so a failed delivery only adds the re-drive note to the reply.
  let redriven = true;
  try {
    const { redriveWithoutReply } = await import('../agent/agent-notice.js');
    const body =
      `${sender} retask on "${task.title}" (${taskId.slice(0, 8)}). Task is back to ${targetStatus}.\n\n` +
      `${sender} directive: ${directive}\n\n` +
      `Task goal: ${task.goal ?? '(none recorded)'}\n\n` +
      `Do the work the directive describes. Don't just acknowledge; do the thing.`;
    // A directive, not a question: it wakes the agent and owes the sender no reply.
    redriven = await redriveWithoutReply({ toAgentId: worker, fromAgentId: pmAgentId, content: body, taskId });
  } catch (err) {
    redriven = false;
    logger.warn('Failed to deliver retask directive to agent', {
      taskId, assignedTo: worker,
      error: err instanceof Error ? err.message : String(err),
    }, pmAgentId);
  }

  logger.info('Task retasked', { taskId, pmAgentId, targetStatus, directiveLength: directive.length }, pmAgentId);
  return (
    `[OK] Retasked "${task.title}" (${taskId}) from ${task.status} to ${targetStatus}. ` +
    (redriven ? `Directive delivered to ${worker}.` : `Directive NOT delivered to ${worker}.${REDRIVE_LATER}`)
  );
}


/** Pause and resume work on a schedule; a row with no first time, rhythm or watch has none. */
function noScheduleRefusal(taskId: string, doing: 'pause' | 'resume'): string | null {
  const row = getDb().prepare('SELECT title, scheduled_start, repeat_interval, watch_json FROM work WHERE id = ?').get(taskId) as
    { title: string; scheduled_start: number | null; repeat_interval: number | null; watch_json: string | null } | undefined;
  if (!row || isSet(row.scheduled_start) || isSet(row.repeat_interval) || isSet(row.watch_json)) return null;
  return (
    `Refused: work_schedule(action="${doing}") is for recurring/scheduled tasks only, "${row.title}" has no schedule. Nothing was changed. ` +
    `For a one-shot task: if the work is done, or cannot be done, hand it in: work_update(action="hand_in", task_id="${taskId}", outcome, proof, note). ` +
    `If you're stuck, call work_update(action="status", ..., status="blocked", notes="why"). ` +
    `A one-shot task waiting on someone is put on hold instead: work_update(action="status", status="paused", notes="what you are waiting for").`
  );
}

export function trackerPauseSchedule(agentId: string, args: Record<string, unknown>): string {
  const rawTaskId = args.taskId as string;
  if (!rawTaskId) return 'Error: taskId is required';

  const resolved = resolveTaskId(rawTaskId, agentId);
  if (!resolved.ok) return formatResolveError('task', rawTaskId, resolved);
  const taskId = resolved.id;

  { const no = taskWriteRefusal(agentId, taskId, 'change the schedule of'); if (no) return no; }   // a schedule is part of the task; the task's editors change it.

  const db = getDb();
  const task = db.prepare(`SELECT w.id AS id, w.title AS title FROM work w WHERE ${taskScope('w')} AND w.id = ?`).get(taskId) as { id: string; title: string } | undefined;
  if (!task) return `Error: Task ${taskId} was deleted before pause could be applied.`;
  { const no = noScheduleRefusal(taskId, 'pause'); if (no) return no; }

  { const no = unreadableResumeTime(args.resume_at); if (no) return no; }
  const until = modelTimeMs(args.resume_at);
  if (isSet(args.reason)) writeTaskLog({ taskId, fromEntity: isPMAgent(agentId) ? 'pm' : `agent:${agentId}`, entryKind: 'observation', actionTaken: 'schedule paused', note: String(args.reason) });
  noteUnsettled(patchWork(taskId, { is_paused: 1, schedule_status: 'paused', paused_until: until }), 'trackerPauseSchedule: schedule paused', { taskId });
  const freshSchedPaused = getTask(taskId);
  if (freshSchedPaused) broadcast({ type: 'tracker:task_updated', data: freshSchedPaused });
  logger.info('Schedule paused', { taskId, until }, agentId);
  return `Schedule paused for "${task.title}". ${until ? `It resumes by itself at ${formatTimeForAgent(until)}.` : 'It does not fire until it is resumed.'}`;
}

/** Resume a paused schedule onto its next occurrence after now (slots passed while paused never fire); null when it has no time. */
export function resumeSchedule(taskId: string, reason: string): string | null {
  const task = scheduleRow(taskId);
  if (!task) return null;
  const { at, lives } = nextRunOf(task, scheduledTaskFromRow(task, {
    is_paused: 0, next_run_at: null, schedule_status: 'waiting',
    last_run_at: task.repeat_interval ? new Date().toISOString() : task.last_run_at as string | null,
  }));
  // An explicit resume also clears any resume time.
  noteUnsettled(setNextRun(taskId, {
    at: tsToMs(at), reason,
    alongside: { is_paused: lives ? 0 : 1, schedule_status: lives ? 'waiting' : 'completed', paused_until: null },
  }), 'schedule resumed', { taskId });
  const fresh = getTask(taskId);
  if (fresh) broadcast({ type: 'tracker:task_updated', data: fresh });
  return at;
}


/** Make a repeating or watching task due now (a watch is told it was asked to run) and kick the one tick; the claim walks the anchor, so the next scheduled time stays. A refusal, or null once done. */
export function runScheduleNow(taskId: string): string | null {
  const task = scheduleRow(taskId);
  if (!task?.repeat_interval && !task?.watch_json) return 'This task runs once; change its time instead.';
  if (task.is_paused === 1) return 'The schedule is paused; resume it first.';
  if (task.schedule_status === 'running') return 'A run is going on now.';
  if (task.schedule_status === 'completed') return 'This schedule has finished.';
  if (ownerHoldStands(taskId, false)) return 'This is on hold; nothing runs until the hold is lifted.';
  const asked = task.watch_json ? { alongside: { watch_seen: JSON.stringify({ ...seenOf(task.watch_seen), pending: 'You were asked to run this now.' }) } } : {};
  setNextRun(taskId, { at: Date.now(), ...asked, reason: 'run now: one extra run; the next scheduled time is kept by the anchor' });
  void import('../scheduler/clock.js').then((m) => m.runSchedulerTick());
  return null;
}

export function trackerRunNow(agentId: string, args: Record<string, unknown>): string {
  const rawTaskId = args.taskId as string;
  if (!rawTaskId) return 'Error: taskId is required';
  const resolved = resolveTaskId(rawTaskId, agentId);
  if (!resolved.ok) return formatResolveError('task', rawTaskId, resolved);
  const taskId = resolved.id;
  { const no = taskWriteRefusal(agentId, taskId, 'run'); if (no) return no; }
  const before = getDb().prepare('SELECT title, next_run_at, watch_json FROM work WHERE id = ?').get(taskId) as { title: string; next_run_at: number | null; watch_json: string | null };
  const why = runScheduleNow(taskId);
  if (why) return `Refused: ${why}`;
  if (before.watch_json) return `Running "${before.title}" now.`;
  return `Running "${before.title}" now. The next scheduled run stays at ${before.next_run_at === null ? 'none' : formatTimeForAgent(before.next_run_at)}.`;
}

export function trackerResumeSchedule(agentId: string, args: Record<string, unknown>): string {
  const rawTaskId = args.taskId as string;
  if (!rawTaskId) return 'Error: taskId is required';

  const resolved = resolveTaskId(rawTaskId, agentId);
  if (!resolved.ok) return formatResolveError('task', rawTaskId, resolved);
  const taskId = resolved.id;

  { const no = taskWriteRefusal(agentId, taskId, 'change the schedule of'); if (no) return no; }   // a schedule is part of the task; the task's editors change it.
  const db = getDb();
  const task = db.prepare(`SELECT ${scheduleRowColumns('w')} FROM work w WHERE ${taskScope('w')} AND w.id = ?`).get(taskId) as Record<string, unknown> | undefined;
  if (!task) return `Error: Task ${taskId} was deleted before resume could be applied.`;
  { const no = finishedScheduleRefusal(taskId, String(task.title ?? 'this task'), 'resumed') ?? noScheduleRefusal(taskId, 'resume'); if (no) return no; }
  const nextRun = resumeSchedule(taskId, 'the schedule was resumed by the agent; walked to the next anchor');
  logger.info('Schedule resumed', { taskId, nextRun }, agentId);
  return `Schedule resumed for "${task.title as string}". ${nextRun === null && getTask(taskId)?.scheduleStatus === 'waiting' ? 'It waits for its words to come up.' : `Next run: ${nextRun ?? 'none'}`}`;
}

