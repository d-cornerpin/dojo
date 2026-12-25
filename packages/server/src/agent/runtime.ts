// The v2 dispatch shell, helpers re-exported via getAgentRuntime, and run lifecycle state shared with v2.
import { orphanedModelRepairText } from './engine-lines.js';
import { tellAgentWhatDojoSent } from './dojo-voice.js';
import type { AgentStatus } from '@dojo/shared';
import { getDb } from '../db/connection.js';
import { getPrimaryAgentId } from '../config/platform.js';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { cancelAgentGenerationJobs } from '../services/generation-jobs.js';
import { notifyUserStop } from './stop-waiters.js';
import { sweepByRowid } from '../memory/message-store.js';
import { runV2Turn } from './v2/loop.js';
import { engineMayWake, writeAgentStatus } from './agent-status.js';
import { STOPPED_RUN_UNWIND_MINUTES } from './stuck-thresholds.js';
import { handBackOrphansOf } from '../work/orphaned-claims.js';
import { callOff, OWNER } from '../work/call-off.js';
import { withUnit, afterCommit } from '../db/unit.js';
import { suppressQueuedReplies } from './v2/deliveries.js';
import { setAgentModel } from './model-switch.js';

// Recoverable provider 4xx classification lives in agent/v2/recovery.ts: telling beats injuring.

const logger = createLogger('runtime');

// Shared with v2; canonical defs live in agent/shared-state.ts; runtime still owns the run lifecycle.
import {
  stopStatusHeartbeat,
  activeRuns, isRunUnwinding,
  pendingWakeups, queuedRunWaiters, declineQueuedWaiters, dropQueuedWake,
  type RunOutcome,
  stoppedAgents,
  preemptedAgents,
  agentStartTimes,
  // Run-scoped stop fence + the registry's ONLY THREE doors; raised by stopAgent, retired by its finally.
  stopFencedRuns,
  isStopFenced,
  // The unwind stamp: written by the run-exit finally below and by nothing else.
  lastRunEndedAt,
  abortInFlight,
  // The count preempt checks first: a background media job is not something a barge-in may tear down.
  countAbortable,
  // The ONE self-wake door: refuses while the user's stop is live, so a stopped run cannot self-restart.
  queueSelfWake,
  // Per-agent preempt cool-down: the voice barge-in path's only governor.
  lastA2APreemptAt,
  A2A_PREEMPT_MIN_INTERVAL_MS,
  // Turn-scoped marker: patience is decided per turn, never by a stale agents.last_error read.
  declaredPatienceHonestFailTurn,
  noteArrivalWhileBusy,
  isStaleWorkingRow,
} from './shared-state.js';
import { currentTurnNumber, markTurnsTerminated } from './v2/turn-record.js';

import { turnBoundary } from './turn-state.js';
import { replacePlaceholdersInBackground } from '../memory/out-of-view.js';
import { armOwedClock, stoppedRequestsOf, waitsForTheCall, type StoppedRequests } from './v2/owed.js';
import { runIsLive } from './ended-mid-run.js';
import { announceLiveWork } from './live-work.js';
import { noteOwnerStop } from '../migration/import-agents.js';
import { serveLater } from './v2/serve-later.js';
import { messageKeptWords } from './v2/error-format.js';
import { setHold } from '../work/done/hold.js';
import { cardOfSql } from '../work/ask-settlement.js';


// Stop a running agent: abort in-flight calls and halt the loop. A request it ended says so on its own row's label.
export function stopAgent(agentId: string): void {
  stoppedAgents.add(agentId);
  // RAISE THE FENCE: stoppedAgents can be lifted by outside doors; only this run's exit lowers the fence.
  const runInFlight = activeRuns.has(agentId);
  if (runInFlight) stopFencedRuns.set(agentId, Date.now());
  // Clear any queued wakeup so the agent doesn't immediately restart after stopping
  dropQueuedWake(agentId);
  // Abort EVERY in-flight call: model.ts's one dial door (openAgentCall) covers compaction, brief, media.
  // scope:'all' is said in ONLY TWO places; the engine narrows to 'turn' so a barge-in spares a render.
  const cut = abortInFlight(agentId, 'user-stop', { scope: 'all' });
  notifyUserStop(agentId); // and every WAIT on a tool call ends now (stop-waiters.ts)

  // Run-once media jobs need explicit cancel: the registry can't reach them; video keeps its own cancel.
  try {
    cancelAgentGenerationJobs(agentId);
  } catch (err) {
    // A bookkeeping table must never stop a stop.
    logger.warn('stop: cancelling open generation jobs failed (non-fatal)', {
      error: err instanceof Error ? err.message : String(err),
    }, agentId);
  }

  // THE STATUS DOES NOT LIE: idle only when nothing is in flight; stopping: true is broadcast-only,
  // the CHECK stays unwidened; the unwinding run keeps 'working' plus heartbeat, safe from the reaper.
  try {
    const status = (getDb().prepare('SELECT status FROM agents WHERE id = ?')
      .get(agentId) as { status?: string } | undefined)?.status ?? 'working';
    if (runInFlight) {
      broadcast({ type: 'agent:status', agentId, status: status as AgentStatus, stopping: true });
    } else {
      stopStatusHeartbeat(agentId);
      // Only a working agent goes idle; a paused or errored one keeps its status.
      if (status === 'working') { writeAgentStatus(agentId, 'idle'); broadcast({ type: 'agent:status', agentId, status: 'idle' }); }
    }
  } catch { /* best effort */ }

  logger.info('Agent stop requested', { runInFlight, callsAborted: cut }, agentId);
}

/** Every Stop door: in one unit its unsent replies go and `callOff` ends each request served and each piece it works
 *  for another agent; a job left with no request is held. Then the agent stops. Import and terminate call `stopAgent`. */
export function stopByOwner(agentId: string): StopOutcome & { nothingRunning?: true } {
  // Loaded late: the voice door imports this module.
  void import('../voice/voice-ws.js').then((v) => v.cutSpeech(agentId))
    .catch((err: unknown) => logger.warn('stop: the voice was not cut', { error: String(err) }, agentId));
  let s: StoppedRequests = { liveRun: false, asks: [], runTasks: [], requests: [], jobs: [] };
  try {
    s = stoppedRequestsOf(agentId);
  } catch (err) {
    logger.error('stop: the request being served could not be read', { error: String(err) }, agentId);
  }
  const toEnd = s.asks.length + s.runTasks.length + s.requests.length;
  if (toEnd === 0 && !runIsLive(agentId)) {
    dropQueuedWake(agentId);   // nothing runs, but the agent's own queued wake-ups go
    return { ended: 0, repliesNotSent: 0, nothingRunning: true };
  }
  try {
    return withUnit(() => {
      // With a run live or unwinding only the stopped request's replies go; with none, every queued reply is what runs.
      const dropped = suppressQueuedReplies(agentId, s.liveRun || isRunUnwinding(agentId) ? s.asks : undefined);
      let ended = s.requests.length + s.runTasks.length;
      const pieces = s.requests.flatMap((r) => getDb().prepare(`SELECT id FROM work WHERE root_kind = 'a2a_thread' AND root_id = ?
        AND assignee_agent = ? AND state IN ('open', 'claimed', 'blocked')`).all(r.threadId, agentId) as Array<{ id: string }>).map((p) => p.id);
      const cancelled: string[] = [];
      for (const id of new Set([...s.asks, ...dropped.askIds])) {
        // Read before the end, which cancels them: the reminders and routines this request set.
        const armed = getDb().prepare(`SELECT c.title FROM work a JOIN work c ON ${cardOfSql('c', 'a')}
          AND c.schedule_status IN ('waiting', 'running') AND c.state NOT IN ('done', 'failed', 'abandoned') WHERE a.id = ?`)
          .all(id) as Array<{ title: string }>;
        const r = callOff(id, OWNER, 'called off by the owner with Stop');
        if (r.kind === 'decided') { ended++; cancelled.push(...armed.map((c) => c.title)); }
        else logger.debug('stop: a request was not called off', { workId: id, why: r.text }, agentId);
      }
      for (const id of pieces) callOff(id, OWNER, 'called off by the owner with Stop');
      for (const r of s.requests) sweepByRowid({ rowid: r.rowid, agentId });
      for (const t of s.jobs) {
        serveLater({ kind: 'task', id: t }, null, 'owner stop');
        const left = getDb().prepare("SELECT 1 FROM work WHERE id = ? AND schedule_status IS NULL AND state NOT IN ('done', 'failed', 'abandoned')").get(t);
        if (left) setHold(t, 'paused', 'stopped by you', 'owner');
      }
      afterCommit(() => void import('../scheduler/runner.js')
        .then(async (runner) => { for (const t of s.runTasks) await runner.onTaskRunComplete(t, 'skipped', 'stopped by the owner'); })
        .catch((err: unknown) => logger.warn('stop: its run was not settled', { error: String(err) }, agentId)));
      return { ended, repliesNotSent: dropped.repliesNotSent, ...(cancelled.length > 0 && { cancelled }) };
    });
  } catch (err) {
    logger.error('stop: the request could not be ended; the agent is stopped anyway', {
      error: err instanceof Error ? err.message : String(err),
    }, agentId);
    return { ended: 0, repliesNotSent: 0 };
  } finally {
    stopAgent(agentId);
    noteOwnerStop(agentId);   // a failed import in flight must not lift the owner's own stop
    announceLiveWork(agentId);   // the frame that takes the stop control away, not waited for
  }
}

export interface StopOutcome { ended: number; repliesNotSent: number; cancelled?: string[] }

/** What a Stop did, in the words every door gives the owner: the requests it ended, the schedules that ended with them,
 *  then the queued replies it kept from going. */
export function stopSaid(r: StopOutcome, lead?: string): string {
  let said = lead ?? (r.ended === 0 ? 'Stopped.' : `Stopped. ${r.ended} ${r.ended === 1 ? 'request' : 'requests'} ended.`);
  if (r.cancelled) {
    const titles = r.cancelled.map((t) => `"${t}"`).join(' and ');
    said += ` The scheduled ${titles} ${r.cancelled.length === 1 ? 'was' : 'were'} cancelled too.`;
  }
  const n = r.repliesNotSent;
  return n === 0 ? said : `${said} ${n === 1 ? 'A queued reply was' : `${n} queued replies were`} not sent.`;
}

// Preempt the current turn so a queued urgent wakeup fires now: abort, mark preempted (catch reads
// a clean end, finally fires the wake). Urgent only; every preempt costs in-flight work. The first
// cool-down fire is immediate (voice barge-in), later ones coalesce onto the unwinding call.
export function preemptAgentForUrgentMessage(agentId: string): boolean {
  const now = Date.now();
  const lastPreemptAt = lastA2APreemptAt.get(agentId);
  if (lastPreemptAt !== undefined && now - lastPreemptAt < A2A_PREEMPT_MIN_INTERVAL_MS) {
    logger.info('Preempt coalesced: within this agent\'s cool-down window, not re-aborting', {
      agentId, sinceLastPreemptMs: now - lastPreemptAt,
    }, agentId);
    return false;
  }
  // The registry holds a SET per agent: size it from TURN-scoped entries only, and the abort matches.
  // Counting a poller returns true on a lie: it burns the cool-down, coalesces the next barge-in,
  // and leaves preemptedAgents armed to read a later unrelated failure as a silent preempt.
  if (countAbortable(agentId, 'turn') === 0) return false;
  lastA2APreemptAt.set(agentId, now);
  preemptedAgents.add(agentId);
  abortInFlight(agentId, 'urgent-preempt', { scope: 'turn' });
  logger.info('Agent run preempted for urgent wakeup', {}, agentId);
  return true;
}

// Declines only when the marker names the agent's latest turn (recordInjury is the only writer, so any
// other turn number is stale); acting on the marker consumes it.
function turnJustEndedOnDeclaredPatience(agentId: string): boolean {
  const markedTurn = declaredPatienceHonestFailTurn.get(agentId);
  if (markedTurn === undefined) return false;
  if (markedTurn !== currentTurnNumber(agentId)) return false;
  declaredPatienceHonestFailTurn.delete(agentId);
  return true;
}

class AgentRuntime {
  // Resolves when the queued turn has run, with its outcome: judges only a turn that actually happened.
  whenQueuedRunEnds(agentId: string): Promise<RunOutcome> {
    return new Promise<RunOutcome>((resolve) => {
      const list = queuedRunWaiters.get(agentId) ?? [];
      list.push(resolve);
      queuedRunWaiters.set(agentId, list);
    });
  }

  async handleMessage(agentId: string, _content: string): Promise<RunOutcome> {
    // Never run a terminated agent: boot re-drain or an A2A kick could otherwise emit a zombie reply.
    const st = getDb().prepare('SELECT status FROM agents WHERE id = ?').get(agentId) as { status?: string } | undefined;
    if (st?.status === 'terminated') {
      logger.info('Skipping run, agent is terminated', { agentId }, agentId);
      declineQueuedWaiters(agentId);
      return 'not-run';
    }
    if (st?.status === 'paused') await (await import('./v2/honest-stop-notes.js')).noteWaitingOfParked(agentId);   // a message to a parked agent is answered on arrival
    // Busy: the ONE direct add. A user stop must not eat an inbound; self-wakes use queueSelfWake only.
    if (activeRuns.has(agentId)) {
      logger.info('Agent busy, queuing wakeup for after current run', { agentId }, agentId);
      pendingWakeups.add(agentId);
      noteArrivalWhileBusy(agentId);   // a command waiting on "your messages come first" is told
      return 'queued';
    }

    if (waitsForTheCall(agentId)) {
      logger.info('Skipping run, the engine event waits for the call to end', { agentId }, agentId);
      declineQueuedWaiters(agentId);
      return 'not-run';
    }

    activeRuns.add(agentId);
    // A stop pressed while nothing ran raised no fence, so it is stale now; a fenced stop still holds this run.
    if (!stopFencedRuns.has(agentId)) stoppedAgents.delete(agentId);
    const servedWaiters = queuedRunWaiters.get(agentId) ?? [];
    queuedRunWaiters.delete(agentId);
    const startedAt = Date.now();
    agentStartTimes.set(agentId, startedAt);
    const ownsAgent = (): boolean => agentStartTimes.get(agentId) === startedAt;

    try {
      // v2 is the only runtime; it owns its recovery cascade, so escaping here is a cascade bug.
      await runV2Turn(agentId);
    } catch (err) {
      // Safety net: recovery.ts is primary (wrapped in v2/loop.ts), so an escape means recovery failed.
      const errMsg = err instanceof Error ? err.message : String(err);
      const errCode = (err as { code?: string } | null | undefined)?.code;
      logger.error('v2 runtime escaped its own recovery cascade', {
        agentId,
        code: errCode,
        error: errMsg.slice(0, 500),
      }, agentId);

      try {
        const db = getDb();
        const row = db.prepare('SELECT status FROM agents WHERE id = ?').get(agentId) as { status?: string } | undefined;
        // Don't clobber 'terminated': an agent that hit a post-completion error stays terminated.
        if (row?.status && row.status !== 'terminated' && ownsAgent()) {
          // The policy stays HERE, the writer owns the statement: same columns, same 400-char slice.
          writeAgentStatus(agentId, 'error', { lastError: `recovery cascade escape: ${errMsg.slice(0, 400)}` });
        }
      } catch { /* best effort */ }

      // Known preflight codes point at the actual fix: preflight threw before the cascade could run.
      let toastError: string;
      let toastCode: 'NO_MODEL' | 'AGENT_NOT_FOUND' | 'MODEL_FAILED';
      if (errCode === 'NO_MODEL' || /no model configured/i.test(errMsg)) {
        toastError = "This agent isn't pointed at a model right now. Open the Agents page, choose this agent and pick a model for it. (Sometimes a provider's API-key change can clear the link, re-selecting the model fixes it.)";
        toastCode = 'NO_MODEL';
      } else if (errCode === 'AGENT_NOT_FOUND') {
        toastError = "That agent couldn't be found in the database. It may have been deleted. Refresh the page and check the Agents list.";
        toastCode = 'AGENT_NOT_FOUND';
      } else {
        toastError = `Agent hit a problem the recovery system could not handle. ${messageKeptWords('next-message')} If it keeps failing, check the Vitals page.`;
        toastCode = 'MODEL_FAILED';
      }

      try {
        broadcast({
          type: 'chat:error',
          agentId,
          error: toastError,
          code: toastCode,
          // Only a model the user must pick is sticky and red; other codes are not theirs to act on.
          severity: toastCode === 'NO_MODEL' ? 'error' : 'warning',
          cardClass: toastCode === 'NO_MODEL' ? 'action' : 'informational',
          retryable: false,
        });
      } catch { /* best effort */ }
    } finally {
      // A run the sweep gave up on and replaced releases nothing: all of it is the newer run's now.
      if (ownsAgent()) this.releaseRun(agentId);
    }
    for (const w of servedWaiters) w('ran');
    return 'ran';
  }

  private releaseRun(agentId: string): void {
    activeRuns.delete(agentId);
    // STAMP it: the caller goes on to a long tail after activeRuns is released; isRunUnwinding reads it.
    lastRunEndedAt.set(agentId, Date.now());
    replacePlaceholdersInBackground(agentId);   // the background folder yielded to this turn; it resumes now
    // Safety net: any throwing or early-return path still stops the heartbeat; the stop is idempotent.
    stopStatusHeartbeat(agentId);

    // Clear a stale preempt flag: a mid-stream abort can skip the loop's own check, and a left-over
    // flag would end the next queued run on entry and stall its message.
    preemptedAgents.delete(agentId);

    if (pendingWakeups.has(agentId)) {
      pendingWakeups.delete(agentId);
      // Clear turnBoundary BEFORE the wakeup so the new run sees all messages
      turnBoundary.delete(agentId);
      // Use a short delay to let any in-flight DB writes finish
      setTimeout(() => {
        // Consult WHY the prior turn ended before the status read: re-driving a declared-patience
        // exhaustion is a cold redial; the injury path already told the human, so this only declines.
        // Requeue via queueSelfWake, never a raw add: this file holds exactly one direct add, so a
        // live stop is honoured. Turn-scoped test: an unscoped read declines an unrelated turn's retry.
        if (turnJustEndedOnDeclaredPatience(agentId)) {
          queueSelfWake(agentId, 'declared-patience-decline-requeue');
          declineQueuedWaiters(agentId);   // no run is coming for them
          logger.info('Queued wakeup declined: the prior turn ended on a declared-patience exhaustion, not auto-redialing the identical request', { agentId }, agentId);
          return;
        }
        // A stop landing while this timer is armed is still a stop: it fires 500 ms later, finds
        // pendingWakeups already consumed, nothing left for stopAgent to clear. Same gate as
        // queueSelfWake; a NEW message arrives via handleMessage's own door, ungated.
        if (isStopFenced(agentId)) {
          logger.info('Queued wakeup declined: the user stopped this agent', { agentId }, agentId);
          declineQueuedWaiters(agentId);
          return;
        }
        // Skip a wake queued before termination: complete_task then a stale wake would revive it.
        // The decline logs once; the message stays persisted for the next inbound or the owed clock.
        if (!engineMayWake(agentId)) {
          declineQueuedWaiters(agentId);
          return;
        }
        logger.info('Processing queued wakeup', { agentId }, agentId);
        // Empty content: the wake picks up new messages via context assembly; the param is unused.
        this.handleMessage(agentId, '').catch(err => {
          logger.error('Queued wakeup failed', {
            agentId,
            error: err instanceof Error ? err.message : String(err),
          }, agentId);
        });
      }, 500); // 500ms is enough for in-flight DB writes to land
    } else {
      turnBoundary.delete(agentId);
      declineQueuedWaiters(agentId);   // no queued wake is left, so no run is coming for them
    }

    // THE ONE OWNER OF THE STOP FLAG'S CLEAR: a checkpoint that sees the stop honours it (pre-call
    // gate, model-call catch, executor); only this retires it, at the end of the run it stopped.
    // A new run's start lifts a FLAG that has no fence (a stop pressed while nothing ran); nothing lifts
    // the FENCE elsewhere.
    stoppedAgents.delete(agentId);
    stopFencedRuns.delete(agentId);
    // The one clock decides when this agent runs next for anything still owed, and sends due replies.
    armOwedClock();
  }

  getAgentUptime(agentId: string): number {
    const startTime = agentStartTimes.get(agentId);
    if (!startTime) return 0;
    return Math.floor((Date.now() - startTime) / 1000);
  }
}

// The one place a stale `working` row is reset: every 5 minutes, whatever the row's age.
const STUCK_AGENT_CHECK_MS = 5 * 60 * 1000;

function recoverStuckAgents(): string[] {
  const reaped: string[] = [];
  try {
    const db = getDb();
    const working = db.prepare("SELECT id, name, status FROM agents WHERE status = 'working'").all() as Array<{ id: string; name: string; status: string }>;
    // Read and written in one synchronous step: a row that left `working` (paused, error) is never set idle.
    for (const agent of working.filter((a) => isStaleWorkingRow(a.id, a.status))) {
      writeAgentStatus(agent.id, 'idle');
      dropQueuedWake(agent.id);
      broadcast({ type: 'agent:status', agentId: agent.id, status: 'idle' });
      const closedTurns = markTurnsTerminated(agent.id);
      reaped.push(agent.id);
      logger.warn('Recovered stuck agent from permanent working state', {
        agentId: agent.id, agentName: agent.name, turnsClosedAsTerminated: closedTurns,
      });
    }

    // THE STOPPED-THEN-WEDGED RUN. A stopped run keeps its `working` row and heartbeat alive so a
    // long unwind is not mistaken for a dead turn; the cost: a teardown that genuinely WEDGES is
    // invisible to the stale query and to the activeRuns guard, so nothing else can reap it. Reap
    // the narrowest case: an EXPLICITLY stopped run past its unwind allowance. A stop means
    // wind down in seconds; hours later nothing is left to protect. Ordinary turns keep the guard.
    // Residual: a merely-catatonic run that resumes can overlap a new turn, bounded because its
    // in-flight calls abort before the entry releases, and a replaced run's `finally` releases nothing.
    const fenceThresholdMs = STOPPED_RUN_UNWIND_MINUTES * 60_000;
    for (const [agentId, stoppedAt] of stopFencedRuns) {
      const fencedForMs = Date.now() - stoppedAt;
      if (fencedForMs < fenceThresholdMs) continue;
      // `'all'` at two sites only; this is the second and last: the user's own stop should have cut this.
      abortInFlight(agentId, 'stuck-stopped-run-reap', { scope: 'all' });
      stopStatusHeartbeat(agentId);
      stopFencedRuns.delete(agentId);
      stoppedAgents.delete(agentId);
      activeRuns.delete(agentId);
      dropQueuedWake(agentId);
      const status = (db.prepare('SELECT status FROM agents WHERE id = ?').get(agentId) as { status?: string } | undefined)?.status;
      if (status === 'working') {
        writeAgentStatus(agentId, 'idle');
        broadcast({ type: 'agent:status', agentId, status: 'idle' });
      }
      logger.error('Recovered a STOPPED agent whose run never tore down', {
        agentId, fencedForMinutes: Math.round(fencedForMs / 60_000), statusWas: status,
      }, agentId);
    }
  } catch (err) {
    logger.error('recoverStuckAgents failed', { error: err instanceof Error ? err.message : String(err) });
  }

  // Piggyback the Dreamer sweep on this tick: a mid-day stall recovers in minutes, not nightly.
  // The sweep is idempotent, guards live batches, and the dynamic import keeps vault off this module.
  void import('../vault/maintenance.js')
    .then(m => m.runDreamerContinuationSweep())
    .catch(err => {
      logger.warn('Dreamer health sweep failed (non-fatal)', { error: err instanceof Error ? err.message : String(err) });
    });
  return reaped;
}

// Orphaned model_id: its row is gone from the models table, so the next message throws before
// any recovery cascade can act. Detected on startup and every 5 min; repaired to 'auto'.
function repairOrphanedModelPointers(): void {
  try {
    const db = getDb();
    const orphans = db.prepare(`
      SELECT a.id, a.name, a.model_id FROM agents a
      LEFT JOIN models m ON m.id = a.model_id
      WHERE a.model_id IS NOT NULL
        AND a.model_id != 'auto'
        AND a.status != 'terminated'
        AND m.id IS NULL
    `).all() as Array<{ id: string; name: string; model_id: string }>;

    for (const agent of orphans) {
      // The one model writer: the row, the role's setting, the change note, and another look at a parked turn.
      void setAgentModel(agent.id, 'auto').catch((err: unknown) => logger.warn('A repaired agent\'s model change did not finish', {
        agentId: agent.id, error: err instanceof Error ? err.message : String(err),
      }));
      logger.warn('Repaired orphaned model_id pointer, set to auto-router', {
        agentId: agent.id,
        agentName: agent.name,
        deadModelId: agent.model_id,
      });
      // chat:error card, severity warning: visible in the dashboard, never iMessages the owner.
      try {
        broadcast({
          type: 'chat:error', cardClass: 'informational',
          agentId: agent.id,
          // The Dojo speaks, never "I"; the agent is told what went out and why.
          error: orphanedModelRepairText(agent.name),
          code: 'MODEL_FAILED',
          severity: 'warning',
          retryable: false,
        });
        tellAgentWhatDojoSent({ agentId: agent.id, recipient: 'the owner (a dashboard card)', text: orphanedModelRepairText(agent.name), why: 'because your model no longer existed and the Dojo switched you to auto-routing' });
      } catch { /* best effort */ }
    }
  } catch (err) {
    logger.error('repairOrphanedModelPointers failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

let sweepsStarted = false;
/** Arms the 5-minute stuck-agent and orphaned-model sweeps, once; the server calls it after the boot reset. */
export function startRuntimeSweeps(): void {
  if (sweepsStarted) return;
  sweepsStarted = true;
  setInterval(() => handBackOrphansOf(recoverStuckAgents(), (id) => getAgentRuntime().handleMessage(id, '')), STUCK_AGENT_CHECK_MS);
  setInterval(repairOrphanedModelPointers, STUCK_AGENT_CHECK_MS);
}

// Runs once at startup after the port bind and migrations (main() calls it there), never module-scope.
// A `working` row the dead process left is the boot reset's (agent-status.ts): it closes turns by the process stamp.
export function runStartupRecoverySweep(): void {
  repairOrphanedModelPointers();
  // A held-call card for the main agent has no consumer (its calls are never held): close it, never re-wake it.
  getDb().prepare(`UPDATE healer_proposals SET status = 'auto_resolved', resolved_at = datetime('now'), result_summary = ?
    WHERE agent_id = ? AND approval_token IS NOT NULL AND (status = 'pending' OR (status = 'approved' AND applied_at IS NULL))`,
  ).run('Nothing waits on this request any more, so it was closed. Nothing was changed.', getPrimaryAgentId());
  // A Healer card approved but never run (a restart cut its run, or an older version left it) closes as failed, unrun.
  getDb().prepare(`UPDATE healer_proposals SET status = 'failed', resolved_at = datetime('now'), result_summary = ?
    WHERE agent_id != ? AND approval_token IS NOT NULL AND status = 'approved' AND applied_at IS NULL`,
  ).run('The Dojo restarted before this approved change was confirmed as run, so it was not run again. If it is still needed, the Healer can propose it again.', getPrimaryAgentId());
}

let runtimeInstance: AgentRuntime | null = null;

export function getAgentRuntime(): AgentRuntime {
  if (!runtimeInstance) {
    runtimeInstance = new AgentRuntime();
  }
  return runtimeInstance;
}

export { AgentRuntime };
