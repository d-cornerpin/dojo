// The sanctioned way to make another agent (usually the primary) AWARE: one brief first-person line.
// Stored role='user' (a 'system' row is invisible to the model), origin_kind='engine', so it lands
// in the EVENTS lane: model-visible, out of the user's chat, never compacted.

import { v4 as uuidv4 } from 'uuid';
import { broadcast } from '../gateway/ws.js';
import { createLogger } from '../logger.js';
import { insertEngineEventIfAbsent } from '../memory/message-store.js';
import { inFlightOccurrence } from '../work/occurrences.js';
import { getDb } from '../db/connection.js';
import { workingExpr } from '../work/terminal-states.js';
import { notWaitingForItsTimeSql, unmetSteps } from '../work/tracker-view.js';
import { heldExpr } from '../work/done/hold.js';
import { isDreamerToPrimary } from '../config/platform.js';
import type { ENGINE_RIDER_INTENTS } from './v2/engine-riders.js';

const logger = createLogger('agent-notice');

export interface AgentNoticeOpts {
  toAgentId: string;
  fromName: string;
  /** ONE short first-person sentence. */
  brief: string;
  intent?: (typeof ENGINE_RIDER_INTENTS)[number];
  selfIntro?: boolean;
}

/** Best-effort: a notice must never break the caller, so errors are swallowed; null on failure. */
export function postAgentNotice(opts: AgentNoticeOpts): string | null {
  const { toAgentId, fromName, brief } = opts;
  if (!toAgentId || !fromName || !brief) return null;
  const trimmed = brief.replace(/\s+/g, ' ').trim();
  const intro = opts.selfIntro === false ? '' : `Hey, this is the ${fromName} agent. `;
  // The `[SOURCE: AGENT NOTICE` prefix is what platform-noise matches to keep notices out of compaction.
  const content = `[SOURCE: AGENT NOTICE from ${fromName}] ${intro}${trimmed}`;
  const id = uuidv4();
  try {
    // An engine notice is inter-agent traffic: it lands on the EVENTS lane, outside the owner's
    // chat table, and ENGINE_RIDER_INTENTS keeps it from ever driving an engine turn of its own.
    insertEngineEventIfAbsent({
      work: null,
      id,
      agentId: toAgentId,
      content,
      sourceAgentId: null,             // a subsystem/service name, not a peer agent id
      originIntent: opts.intent ?? 'agent_notice',
    });
    // Inter-agent traffic broadcasts on `interagent:message`, never `chat:message`.
    broadcast({
      type: 'interagent:message',
      agentId: toAgentId,
      message: {
        id,
        agentId: toAgentId,
        role: 'user',
        content,
        createdAt: new Date().toISOString(),
        sourceAgentId: null,
        senderName: fromName,
        recipientName: null,
        threadId: null,
        intent: opts.intent ?? 'agent_notice',
        requiresResponse: false,
        originKind: 'engine',
      },
    });
    return id;
  } catch (err) {
    logger.warn('postAgentNotice failed (non-fatal)', {
      toAgentId, fromName, error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** A re-drive that WAKES an agent and owes nobody a reply: as an A2A QUESTION the one reply bit
 *  would make it a request owed its own turns until a reply lands, then given up.
 *  It rides as an events-lane engine event, which the one clock serves. Best-effort, never throws. */
export async function redriveWithoutReply(opts: {
  toAgentId: string; fromAgentId: string | null; content: string; taskId: string | null; request?: string | null; decides?: string | null;   // request: the person's message the work is for; decides: rooted in that task, not its work
}): Promise<boolean> {
  try {
    insertEngineEventIfAbsent({
      id: uuidv4(), agentId: opts.toAgentId, content: opts.content, sourceAgentId: opts.fromAgentId,
      originIntent: 'tracker',
      work: opts.taskId ? { taskId: opts.taskId, runId: inFlightOccurrence(opts.taskId)?.id ?? null, rootKind: opts.request ? 'ask' : 'task', rootId: opts.request ?? opts.taskId }
        : opts.decides ? { taskId: null, runId: null, rootKind: 'task', rootId: opts.decides } : null,
    });
    (await import('./v2/owed.js')).armOwedClock();
    return true;
  } catch (err) {
    logger.warn('re-drive could not be delivered', { toAgentId: opts.toAgentId, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** A task moved from one agent to another (`byAgentId`, null for the owner): the new one is woken when the task can be
 *  worked now, the old one told to stop when it was working on it. Nobody is told of their own move. */
export function announceReassignment(p: { taskId: string; fromAgentId: string | null; toAgentId: string; byAgentId: string | null }): void {
  const { taskId, fromAgentId, toAgentId, byAgentId } = p;
  if (fromAgentId === toAgentId) return;
  const task = getDb().prepare(
    `SELECT w.title, w.depends_on, ${workingExpr('w')} AS working,
            (${workingExpr('w', true)} AND w.is_paused = 0 AND NOT ${heldExpr('w')} AND ${notWaitingForItsTimeSql('w')}) AS startable
       FROM work w WHERE w.id = ?`,
  ).get(Date.now(), taskId) as { title: string | null; depends_on: string | null; working: number; startable: number } | undefined;
  if (!task) return;
  const by = byAgentId ? (getDb().prepare('SELECT name FROM agents WHERE id = ?').get(byAgentId) as { name: string } | undefined)?.name ?? byAgentId : 'the owner';
  const named = `"${task.title ?? taskId}" [${taskId}]`;
  if (task.working && fromAgentId && fromAgentId !== byAgentId) {
    postAgentNotice({ toAgentId: fromAgentId, fromName: 'the task board', selfIntro: false, brief: `Your task ${named} was given to another agent by ${by}. Stop working on it.` });
  }
  if (task.startable && (task.working || unmetSteps(JSON.parse(task.depends_on ?? '[]') as string[]).length === 0) && toAgentId !== byAgentId && !isDreamerToPrimary(byAgentId, toAgentId)) {
    void redriveWithoutReply({ toAgentId, fromAgentId: byAgentId, taskId, content: `[Engine hint: ${by} gave you the task ${named}. Start it now.]` });
  }
}
