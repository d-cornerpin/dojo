// "YOUR MESSAGES COME FIRST." A message ARRIVING while a command runs is answered first; an ask already open when the
// command began interrupts it only once its person has waited unheard; after a hand-back the agent owns the job.
import { newestMessageSeq } from '../../memory/store.js';
import { onArrivalWhileBusy } from '../shared-state.js';
import { ENGINE_START_ACK_AFTER_MS, turnContext, type TurnContext } from '../turn-context.js';
import { personArrivedSince } from '../v2/counterparty.js';
import { handToBackground } from '../effects/proc-tree.js';
import { announceLiveWork } from '../live-work.js';
import { recordHandOff, settleHandOff, endHandOff } from '../background-commands.js';
import { getTurnScopedImRecipient } from '../../services/imessage-bridge.js';
import { untilUserStop } from '../stop-waiters.js';
import { tellAgentAndWake, requesterReachSentence } from '../wake-with-notice.js';
import type { PersonFirst } from './process-run.js';
import { getCurrentToolCallId } from '../turn-state.js';
import { liftAfterCommand, requestBehindCommand } from '../../work/ask-settlement.js';
import { exitStatusOf, NO_RESULT_FAILURE } from '../../work/command-status.js';
import { redactText } from '../../inspect/redact.js';
import { retainFilledValues } from '../../credentials/secret-values.js';

/** The exec door's person-first wiring for one call by `agentId`, which runs `command` (blanked, then cut, for the record). */
export function personFirstFor(agentId: string, command: string): PersonFirst {
  const blanked = redactText(command, [agentId]);
  const what = blanked.length > 200 ? `${blanked.slice(0, 200)}...` : blanked;
  let unheardIn: TurnContext | undefined;
  return {
    watchFrom() {
      const sinceSeq = newestMessageSeq() ?? 0;
      let resolve: (why: 'person' | 'unheard') => void = () => {};
      const arrived = new Promise<'person' | 'unheard'>((r) => { resolve = r; });
      const off = onArrivalWhileBusy(agentId, () => {
        try { if (personArrivedSince(agentId, sinceSeq)) resolve('person'); } catch { /* keep waiting on the command */ }
      });
      const unheard = setTimeout(() => {
        // A later call of the same answer was written for after this command: it never runs beside it.
        // One command a turn moves so: the request waits on that one.
        const ctx = turnContext(agentId), last = ctx?.refusedOnceSigs.answer?.at(-1) as { id?: string } | undefined;
        try { if (last?.id === getCurrentToolCallId(agentId) && !ctx?.commandOut && ctx?.personUnheard?.()) { unheardIn = ctx; resolve('unheard'); } } catch { /* keep waiting on the command */ }
      }, ENGINE_START_ACK_AFTER_MS);
      return { arrived, cancel: () => { off(); clearTimeout(unheard); } };
    },
    handedBack(pid, outcome) {
      // All of this happens before any await: nothing can reach the child before it is backgrounded.
      const askedOnIMessage = getTurnScopedImRecipient(agentId);
      // The row carries the call id, so the ledger writes "still running" and settles it by that id.
      const callId = getCurrentToolCallId(agentId);
      const backgrounded = pid !== undefined && handToBackground(agentId, pid, what);
      const recordId = backgrounded || callId
        ? recordHandOff({ agentId, pid: pid ?? 0, what, startedAt: Date.now(), callId })
        : null;
      if (unheardIn && recordId) unheardIn.commandOut = recordId;
      announceLiveWork(agentId);
      const releaseHeld = retainFilledValues(agentId);
      const stop = untilUserStop(agentId);
      let stoppedByOwner = false;
      void stop.stopped.then(() => { stoppedByOwner = true; });
      void (async () => {
        try {
          const text = redactText(await outcome.catch(() => NO_RESULT_FAILURE), [agentId]);
          announceLiveWork(agentId);
          const elsewhere = askedOnIMessage ? await requesterReachSentence(askedOnIMessage) : 'If the person who asked is on the dashboard, your written reply reaches them.';
          // In one step with the notice: a turn that ends sees the command running, or its result.
          if (recordId) settleHandOff(recordId, exitStatusOf(text));
          if (recordId && !stoppedByOwner) liftAfterCommand(recordId);
          const request = recordId ? requestBehindCommand(recordId)?.state : undefined;
          const reach = request === 'open' || (unheardIn && request === 'claimed') ? 'Your written reply reaches the person who asked.' : elsewhere;
          const saved = await tellAgentAndWake({
            // A request served again reads it in its own turn; for any other it is a turn of its own.
            agentId, from: 'Dojo: background command', intent: request === 'open' ? 'agent_notice' : 'background_command_done', inFailureTurn: stoppedByOwner,
            brief: `${stoppedByOwner ? 'The owner pressed Stop, which ended this command; do not run it again unless the owner asks. ' : ''}The command that went on in the background${pid !== undefined ? ` (pid ${pid})` : ''}, ${what}, has ended. ${reach} Its result:\n${text}`,
          });
          // Off the record only once the result is saved for the agent.
          if (recordId && saved) endHandOff(recordId);
        } finally { stop.dispose(); releaseHeld(); }
      })().catch(() => { /* the record stays, so a restart still tells the agent */ });
    },
    lineSeen(pid, line, wakeOn) {
      // The line wakes the agent once while the command runs on; the end wake still carries its result.
      void tellAgentAndWake({
        agentId, from: 'Dojo: background command', intent: 'background_command_done', inFailureTurn: false,
        brief: `The command you started in the background${pid !== undefined ? ` (pid ${pid})` : ''}, ${what}, printed a line with "${wakeOn}": ${redactText(line, [agentId])}. It is still running; you are woken again with its result when it ends.`,
      }).catch(() => { /* this wake is lost; the end wake still comes */ });
    },
  };
}
