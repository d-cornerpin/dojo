import { createLogger } from '../logger.js';
import { getDb } from '../db/connection.js';
import { isStopFenced } from '../agent/shared-state.js';
import { turnContext } from '../agent/turn-context.js';
import { serveLater } from '../agent/v2/serve-later.js';
import { linkedTaskOf } from './ask-settlement.js';
import { originOfTasks } from './job-origin.js';
import { askIdForMessage } from './store.js';
import { requestsClaimedBy, tasksServedBy } from './task-turns.js';
import { ENGINE_SCAFFOLD_ROOT_KIND, PARKED_JOB_TITLE } from './tracker-view.js';
import { openTrackerTask } from './tracker-store.js';

const logger = createLogger('job-continuation');

/** The park's own task: one working task, linked to the request it serves when there is one (and its thread, for
 *  another agent's request). */
export function openEngineScaffoldTask(agentId: string, title: string, turn: number, request: { messageId: string | null; convKey: string | null; threadId?: string | null }): string {
  return openTrackerTask({
    title, assignedTo: agentId, createdBy: agentId, status: 'in_progress', rootKind: ENGINE_SCAFFOLD_ROOT_KIND,
    a2aThreadId: request.threadId ?? null,
    origin: { kind: 'engine_scaffold', sourceMessageId: request.messageId, turn, convKey: request.convKey },
  });
}

/** The person's own unanswered message on a turn that also carries their parked job: it is no part of that job. Null
 *  once it is answered, and on every other turn. */
export function requestBesideJob(agentId: string): string | null {
  const bag = turnContext(agentId);
  if (!bag?.servedJob || bag.root?.kind !== 'ask' || originOfTasks(agentId, [bag.servedJob])?.messageId === bag.root.id) return null;
  const ask = getDb().prepare('SELECT state FROM work WHERE id = ?').get(askIdForMessage(bag.root.id)) as { state: string } | undefined;
  return ask?.state === 'claimed' ? bag.root.id : null;
}

/** ONE task carries the turn's work: the one of its request beside a carried job (none: the park opens it), else the one
 *  the turn was started from, else the one linked to its request, else the first the turn served. */
export const jobOfTurn = (agentId: string, request: string | null): string | null =>
  requestBesideJob(agentId) ? linkedTaskOf(agentId, request) : turnContext(agentId)?.servedJob ?? linkedTaskOf(agentId, request) ?? tasksServedBy(agentId)[0] ?? null;

/** The request this turn serves: the one beside a carried job, else the one person's request it claimed (none when it
 *  claimed two), else another agent's request. */
export function requestOfTurn(agentId: string): string | null {
  const bag = turnContext(agentId);
  if (bag?.turnNumber === undefined) return null;
  const beside = requestBesideJob(agentId);
  if (beside) return beside;
  const asks = requestsClaimedBy(agentId, bag.turnNumber);
  if (asks.length > 1) return null;
  return asks.length === 1 ? asks[0]!.slice('ask:'.length) : bag.servedRequest?.messageId ?? null;
}

/** THE ONE DEFINITION OF "PARK": the job's task gets its due time; with no task, the turn opens the engine task first,
 *  for the request or person it serves. A turn serving neither continues nothing, and a stopped run parks nothing. */
export function parkJob(agentId: string, reason: string, due: number | 'event', after?: Promise<unknown>): boolean {
  const bag = turnContext(agentId);
  if (isStopFenced(agentId)) return false;
  const request = requestOfTurn(agentId);
  const job = jobOfTurn(agentId, request)
    ?? (bag?.turnNumber !== undefined && (request || bag.convKey)
      ? openEngineScaffoldTask(agentId, request ? PARKED_JOB_TITLE : 'Long job (opened by the Dojo)', bag.turnNumber, { messageId: request, convKey: bag.convKey ?? null, threadId: bag.servedRequest?.threadId })
      : null);
  if (!job) { logger.info('park: no task, request or person, nothing continues', { agentId, reason }, agentId); return false; }
  serveLater({ kind: 'task', id: job }, due === 'event' ? Date.now() + 15 * 60_000 : due, reason);
  const arrived = (): void => serveLater({ kind: 'task', id: job }, Date.now(), `${reason}: the event arrived`, { onlyIfParked: true });
  if (after) void after.then(arrived, arrived);
  if (bag) bag.jobParked = job;
  return true;
}
