// The executor stops waiting when the owner presses Stop: each call in `run-one.ts` races the stop
// (`stop-waiters.ts`); a cut call's slot reads CUT_BY_STOP; a call the stop kept from starting reads CANCELLED_BY_STOP.
// Not a timeout: no tool run is bounded. The tool's own cancel handles the action. This file never applies an abandoned
// call's late result; its slot says an action may already have happened, and the owner and the agent are told the real outcome when it settles.

import { classifyTool, type ToolCall } from '@dojo/shared';
import { untilUserStop } from '../../../stop-waiters.js';
import { broadcast } from '../../../../gateway/ws.js';
import { createLogger } from '../../../../logger.js';
import { toolResultOf, type ToolOutcome } from '../../../tool-outcome.js';
import { outboundChannelForTool } from '../../outbound.js';
import type { PendingToolResult } from './index.js';
import { NOTHING_RAN } from '../../../engine-lines.js';
import { postAgentNotice } from '../../../agent-notice.js';
import { argsForPeople } from '../../../../credentials/secret-fields.js';
import { changesSomething } from '../../../tools/registry.js';
import { identicalCallSignature } from '../../repeat-rule.js';
import { exitStatusOf } from '../../../../work/command-status.js';

const logger = createLogger('v2-loop');

/** The slot text for a call the owner's stop kept from starting. Shared with the executor's not-started arm. */
export const CANCELLED_BY_STOP = `${NOTHING_RAN} Stopped by the owner before it started.`;
/** The slot text for a call the stop cut while it ran: something may have happened, so it carries no NOTHING_RAN. */
const CUT_BY_STOP = 'Stopped by the owner while it was running.';
const MAY_HAVE_ACTED = ' What it does may already have happened. Check before doing it again.';

export type StopRace =
  | { readonly stopped: false; readonly outcome: ToolOutcome }
  | { readonly stopped: true; readonly result: PendingToolResult };

/** Run one tool call unless the owner stops it: a standing stop never starts it; a stop that lands
 *  while it runs ends the wait now and abandons the call. */
export async function runUnlessStopped(
  agentId: string, tc: ToolCall, start: () => Promise<ToolOutcome>,
): Promise<StopRace> {
  const wait = untilUserStop(agentId);
  if (wait.already) return { stopped: true, result: cancelled(agentId, tc, CANCELLED_BY_STOP) };
  const work = start();
  let winner: { outcome: ToolOutcome } | 'stop';
  try {
    winner = await Promise.race([work.then((outcome) => ({ outcome })), wait.stopped.then(() => 'stop' as const)]);
  } finally {
    wait.dispose();
  }
  if (winner !== 'stop') return { stopped: false, outcome: winner.outcome };

  // The declaration says what changes the world; the name only widens the warning, to the Dojo's own books.
  const acted = changesSomething(tc.name, tc.arguments) || classifyTool(tc.name, tc.arguments) !== 'retrieval';
  logger.info('v2: owner stop ended the wait on a running tool call', { tool: tc.name }, agentId);
  followAbandoned(agentId, tc, work);
  return { stopped: true, result: cancelled(agentId, tc, CUT_BY_STOP + (acted ? MAY_HAVE_ACTED : '')) };
}

function cancelled(agentId: string, tc: ToolCall, content: string): PendingToolResult {
  // The dashboard's card for this call is closed now, not left spinning on a call nobody awaits.
  try { broadcast({ type: 'chat:tool_result', agentId, tool: tc.name, result: content }); } catch { /* best effort */ }
  return { toolCallId: tc.id, name: tc.name, content, isError: true };
}

/** What the owner calls each send channel, and what a finished one has been. */
const CHANNEL_WORDS: Readonly<Record<string, readonly [string, string]>> = {
  email: ['email', 'sent'], teams: ['Teams message', 'sent'], sms: ['text message', 'sent'],
  imessage: ['iMessage', 'sent'], phone: ['call', 'placed'],
};

type CutOutcome = 'finished' | 'failed' | 'unsettled';
/** `readBy`: the model answer (its call list) that first read the record. */
const cutSends = new Map<string, { outcome: CutOutcome; readBy?: readonly ToolCall[] }>();
const cutKey = (agentId: string, tc: ToolCall): string => `${agentId}|${identicalCallSignature(tc.name, tc.arguments)}`;
/** A send Stop cut, read by the first `answer` that repeats it, by each identical call in it; a later answer's repeat
 *  drops the record and gets null, as when there is none. */
export function stopCutOutcome(agentId: string, tc: ToolCall, answer: readonly ToolCall[]): CutOutcome | null {
  const key = cutKey(agentId, tc);
  const cut = cutSends.get(key);
  if (!cut) return null;
  cut.readBy ??= answer;
  if (cut.readBy === answer) return cut.outcome;
  cutSends.delete(key);
  return null;
}

/** The abandoned call keeps its own life; its result is read here only. An action (send, write, command) is
 *  reported to the owner and to the agent, in the same words, when it lands; a read is only logged. */
function followAbandoned(agentId: string, tc: ToolCall, work: Promise<ToolOutcome>): void {
  const isAction = changesSomething(tc.name, tc.arguments);
  const key = cutKey(agentId, tc);
  if (outboundChannelForTool(tc.name) !== null) cutSends.set(key, { outcome: 'unsettled' });
  const settle = (became: 'finished' | 'failed' | 'never-ran'): void => {
    const cut = cutSends.get(key);
    if (became === 'never-ran') cutSends.delete(key);   // nothing went, so the same send is no repeat
    else if (cut) cut.outcome = became;   // a dropped record is not made again
    const words = ownerWords(tc.name, became);
    const args = JSON.stringify(argsForPeople(tc.name, tc.arguments) ?? {}).slice(0, 200);
    if (isAction) tellOwner(agentId, words);
    if (isAction) postAgentNotice({ toAgentId: agentId, fromName: 'Stop', brief: `The owner pressed Stop while your ${tc.name} call ${args} was running. The owner was told: "${words}"`, selfIntro: false });
  };
  work.then(
    (outcome) => {
      const r = toolResultOf(outcome);
      logger.info('v2: a call abandoned by the owner\'s stop settled', { tool: tc.name, isError: r.isError === true }, agentId);
      // A command a signal ended is no tool error: its text says so.
      settle(r.content.startsWith(NOTHING_RAN) ? 'never-ran' : r.isError !== true && exitStatusOf(r.content) === 'exit 0' ? 'finished' : 'failed');
    },
    (err: unknown) => {
      logger.info('v2: a call abandoned by the owner\'s stop threw', {
        tool: tc.name, error: err instanceof Error ? err.message : String(err),
      }, agentId);
      settle('failed');
    },
  );
}

/** The plain sentence. A send names what it was; any other action names the tool. */
function ownerWords(tool: string, became: 'finished' | 'failed' | 'never-ran'): string {
  const channel = outboundChannelForTool(tool);
  const words = channel === null ? null : CHANNEL_WORDS[channel] ?? ['message', 'sent'];
  if (words !== null) {
    const [noun, done] = words;
    if (became === 'never-ran') return `After you pressed Stop: the ${noun} had not gone out yet, and it was not ${done}.`;
    return became === 'finished'
      ? `After you pressed Stop: the ${noun} had already been ${done}, and it cannot be called back.`
      : `After you pressed Stop: the ${noun} was cut off while it was being ${done}. Dojo could not confirm it went out, so check before trying again.`;
  }
  if (became === 'never-ran') return `After you pressed Stop: ${tool} did not run.`;
  return became === 'finished'
    ? `After you pressed Stop: ${tool} had already finished, so what it did stands.`
    : `After you pressed Stop: ${tool} was cut off and did not finish.`;
}

function tellOwner(agentId: string, words: string): void {
  try { broadcast({ type: 'chat:error', cardClass: 'informational', agentId, error: words, severity: 'warning', retryable: false }); } catch { /* best effort */ }
}
