// The one piece of work on this Mac's screen a dashboard shows live: it begins with an agent's first act on the screen
// for a request, and ends with the turn. Nothing is captured here: a dashboard that is looking opens the viewer itself.
import type { ScreenWorkEvent } from '@dojo/shared';
import { broadcast } from '../gateway/ws.js';
import { turnContext } from '../agent/turn-context.js';
import { getDb } from '../db/connection.js';
import { nameOf } from '../healer/owner-notices.js';
import { originOfTasks, type JobOrigin } from '../work/job-origin.js';
import { THREAD_HOP_CAP, askIdForMessage } from '../work/store.js';
import { isScreenShareEnabled } from './manager.js';

/** The last act stays in view this long, and the next turn of the same request goes on in the same picture. */
const STAYS_MS = 5_000;
let current: ScreenWorkEvent | undefined;
let ending: ReturnType<typeof setTimeout> | undefined;

export const screenWork = (): ScreenWorkEvent | undefined => current;

export function endScreenWork(): void {
  clearTimeout(ending);
  const was = current;
  current = undefined;
  if (was) broadcast({ ...was, active: false });
}

const askOrThread = (from: JobOrigin | null) => from?.kind === 'ask' ? from.messageId : from?.threadId;

/** The request behind a thread: up from the newest piece handed out on it, past the helpers and tasks between. */
function requestBehind(id: string, hops = THREAD_HOP_CAP): string {
  const up = getDb().prepare(`SELECT a.id, a.kind, a.root_kind, a.root_id, a.agent_id FROM work p JOIN work a ON a.id = p.parent_id
    WHERE p.root_kind = 'a2a_thread' AND p.root_id = ? ORDER BY p.opened_at DESC, p.rowid DESC LIMIT 1`).get(id) as
    { id: string; kind: string; root_kind: string; root_id: string; agent_id: string } | undefined;
  if (!up || hops === 0) return id;
  if (up.kind === 'ask') return up.root_id;
  return requestBehind((up.root_kind === 'a2a_thread' ? up.root_id : askOrThread(originOfTasks(up.agent_id, [up.id]))) ?? up.id, hops - 1);
}

/** The request an agent works for now: what its turn or its task came from. A helper's piece of it counts as the request. */
function requestOf(agentId: string): string {
  const { root, servedWork, turnNumber } = turnContext(agentId) ?? {};
  const own = root?.kind === 'engine' ? null : root;   // an event's own id is no request; the task it is about has one
  const task = servedWork?.taskId;
  const from = !own && task ? originOfTasks(agentId, [task]) : null;
  return requestBehind(own?.id ?? askOrThread(from) ?? task ?? root?.id ?? `${agentId}:${turnNumber ?? ''}`);
}

/** Does its turn work for a person's request, also through a helper's result or a task's wake? A routine's run does not. */
export const worksForPerson = (agentId: string): boolean => turnContext(agentId)?.root?.kind === 'ask' || !!getDb().prepare("SELECT 1 FROM work WHERE id = ? AND kind = 'ask'").get(askIdForMessage(requestOf(agentId)));

/** An agent is about to act on the screen. The request names the run, so a view the owner closed stays closed for it. */
export function actingOnScreen(agentId: string): void {
  if (!isScreenShareEnabled()) return;
  const turn = turnContext(agentId);
  const runId = requestOf(agentId);
  const showing = () => current?.runId === runId && current.agentId === agentId;
  clearTimeout(ending);
  if (!showing()) broadcast(current = { type: 'screen:work', agentId, agentName: nameOf(agentId), runId, active: true });
  const over = () => { if (showing()) { clearTimeout(ending); ending = setTimeout(endScreenWork, STAYS_MS); ending.unref(); } };
  if (turn) turn.atEnd.set('screen', over); else over();
}

/** Does this AppleScript work in front of the person: bring an app forward, press or type? */
export const scriptShowsOnScreen = (script: string): boolean => /\bactivate\b|\b(?:keystroke|key code|click|perform action)\b/i.test(script);
