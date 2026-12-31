// The gates that can refuse a call before it runs: the room of one answer, the start-line hold, the main agent's warn-once hurdle, the routine-makes-routine hold, the send holds (`holdSendOnce`:
// each reason holds a call that speaks to a person once; the identical call goes) and the never-mind hold, plus the hoarding advisory, which refuses nothing.
// A refusal comes back as `{ state, refusal }` and `run-one.ts` returns it as the call's result.

import { broadcast } from '../../../../gateway/ws.js';
import { isPrimaryAgent } from '../../../../config/platform.js';
import { wouldWreck } from '../../../destructive-gate.js';
import { NOTHING_RAN } from '../../../engine-lines.js';
import { identicalCallSignature } from '../../repeat-rule.js';
import { BESIDE_WORDS_ID } from '../../../text-tool-fallback.js';
import { isOwnerIMessageRecipient } from '../../../../services/safe-senders.js';
import { LOADING_GATE_THRESHOLD, isStructuringTool } from '../../classifiers/hoarding.js';
import { classifyConcurrency } from '../../classifiers/concurrency.js';
import { persistEngineSteer } from '../../engine-steer.js';
import { CALLS_PER_ANSWER, type AgentTurnState } from '../../state.js';
import { steerFired } from '../../steer-queue.js';
import { replyChannelWords, userWords } from '../../turn-address.js';
import { personShownALineThisTurn } from '../../person-shown-this-turn.js';
import { createLogger } from '../../../../logger.js';
import { getDb } from '../../../../db/connection.js';
import { receiptWords, startOf } from '../../../../receipts/store.js';
import { REDACTED_CREDENTIAL, wordsBehind } from '../../../../credentials/secret-values.js';
import { recipientIdsMatch } from '../../../recipient-identity.js';
import { outboundChannelForTool, outboundRecipientForTool, outboundWordsForTool } from '../../outbound.js';
import { addressesIn } from '../../send-recipient.js';
import { requestsTakenUpBy, servedBy, takenUp } from '../../../../work/task-turns.js';
import { standing } from '../../work-lineage.js';
import { renderInstant } from '../../../../memory/message-stamp.js';
import { resolveAgentRef } from '../../../tool-helpers.js';
import { toolOpKey } from '../../../../tools/work-verbs.js';
import { sendsAs } from '../../../tools/sends-as.js';
import { mayReachOthersOn } from '../../../access/read.js';
import { cleanEmailAddress } from '../../../../services/owner-mailboxes.js';
import { isHouseholdAddress } from '../../channel-auth.js';
import { ownerWords, ROW_COLS } from '../../../../tracker/owner-words.js';
import type { TurnContext } from '../../../turn-context.js';
import type { ToolCall } from '@dojo/shared';
import type { ExecuteContext, PendingToolResult } from './index.js';
import { stopCutOutcome } from './stop-race.js';
import { techniqueChangeGate } from '../../../../techniques/change-gate.js';

const logger = createLogger('v2-loop');

/** The one call kept past the limit does not run; its result tells the agent of every call that did not. */
function pastTheAnswersRoom(tc: ToolCall, { toolCalls, callsAsked = toolCalls.length }: ExecuteContext['result']): PendingToolResult | null {
  if (toolCalls.findIndex((c) => c.id === tc.id) < CALLS_PER_ANSWER) return null;
  const after = callsAsked - CALLS_PER_ANSWER - 1;
  return { toolCallId: tc.id, name: tc.name, isError: true,
    content: `${NOTHING_RAN} This answer asked for ${callsAsked} calls, and only the first ${CALLS_PER_ANSWER} of an answer run: this call${after > 0 ? ` and the ${after} after it` : ''} did not. `
      + 'Make what you still need of them in your next answer.' };
}

/** Hurdle, never a block: a main-agent call that could wreck the Mac or the Dojo is warned once; the identical repeat runs. */
function hurdle(agentId: string, tc: ToolCall, refusedOnceSigs: TurnContext['refusedOnceSigs']): PendingToolResult | null {
  const loss = isPrimaryAgent(agentId) ? wouldWreck(tc.name, (tc.arguments ?? {}) as Record<string, unknown>) : null;
  const sig = `hurdle|${identicalCallSignature(tc.name, tc.arguments)}`;
  if (!loss || refusedOnceSigs.has(sig)) return null;
  refusedOnceSigs.add(sig);
  return {
    toolCallId: tc.id,
    name: tc.name,
    content: `${NOTHING_RAN} This call would ${loss}. If that is what you mean to do, repeat the exact same call in this same turn and it will run.`,
    isError: true,
  };
}

/** A hold, never a block: a call quoted inside an answer may be an example, so it is held once. */
function besideWords(tc: ToolCall, refusedOnceSigs: TurnContext['refusedOnceSigs']): PendingToolResult | null {
  const sig = `beside-words|${identicalCallSignature(tc.name, tc.arguments)}`;
  if (!tc.id.startsWith(BESIDE_WORDS_ID) || refusedOnceSigs.has(sig)) return null;
  refusedOnceSigs.add(sig);
  return { toolCallId: tc.id, name: tc.name, isError: true,
    content: `${NOTHING_RAN} This call was written inside an answer, so it may be an example. If you meant it, make the call alone, with no other words.` };
}

/** The runs behind this one, counted up to 4: its job was opened by a run, whose job was opened by a run. */
const runsBehind = (runId: string): number => (getDb().prepare(
  `WITH RECURSIVE back(run, n) AS (SELECT ?, 0 UNION ALL SELECT t.root_id, n + 1 FROM back
     JOIN work r ON r.id = back.run JOIN work j ON j.id = r.parent_id
     JOIN turns t ON t.agent_id = j.requester_id AND t.turn_number = j.origin_turn AND t.root_kind = 'occurrence' WHERE n < 4)
   SELECT MAX(n) AS n FROM back`,
).get(runId) as { n: number }).n;

/** Loop protection, never a block: a scheduled run's call that opens another repeating schedule, or one more timed job
 *  from the run with exactly three behind it, is refused once; the repeat goes, and the later runs of that chain pass. */
function routineMakesRoutine(tc: ToolCall, turnCtx: TurnContext, refusedOnceSigs: TurnContext['refusedOnceSigs']): PendingToolResult | null {
  const a = (tc.arguments ?? {}) as Record<string, unknown>;
  const sig = `routine|${identicalCallSignature(tc.name, tc.arguments)}`;
  if (tc.name !== 'work_open' || turnCtx.root?.kind !== 'occurrence' || refusedOnceSigs.has(sig)) return null;
  const op = toolOpKey(tc.name, tc.arguments);
  const timed = (op === 'work_open:reminder' && a.when) || (op === 'work_open:task' && a.scheduled_start);
  const why = a.repeat_unit || a.repeat_interval || a.watch
    ? "and this call makes another repeating schedule; routines that make routines can multiply."
    : timed && runsBehind(turnCtx.root.id) === 3
      ? 'the latest of a chain in which each run set up the next, and this call sets up one more; such a chain can go on without end.'
      : null;
  if (why === null) return null;
  refusedOnceSigs.add(sig);
  return { toolCallId: tc.id, name: tc.name, isError: true,
    content: `${NOTHING_RAN} This turn is a scheduled run, ${why} If this run's instructions call for it, repeat the exact same call in this same turn and it will be made.` };
}

/** The words each send door gives its receipt, from the call's arguments; '' for a door that stores none. */
const sentTextOf = (tool: string, a: Record<string, unknown>): string =>
  tool === 'imessage_send' ? String(a.message ?? '') : tool === 'sms_send' ? String(a.body ?? '')
    : tool === 'gmail_send' || tool === 'outlook_send' ? `${String(a.subject ?? '')}: ${String(a.body ?? '')}` : '';

/** One reason to hold a call that speaks to a person: its sentences and its once-key, or null when it does not apply. */
type SendHold = (tc: ToolCall, ctx: ExecuteContext) => { why: string; key: string } | null;

/** Loop protection, never a block: a send this request made before, or for a run already delivered, is refused once; the repeat goes. */
const repeatSend: SendHold = (tc, { agentId, turnCtx }) => {
  const turn = turnCtx.turnNumber;
  const args = (tc.arguments ?? {}) as Record<string, unknown>;
  const tool = tc.name.replace(/^user_/, '');
  const text = startOf(sentTextOf(tool, args));
  const recipient = outboundRecipientForTool(tc.name, args);
  if (turn === undefined || !text || !recipient) return null;
  const served = servedBy(agentId, turn);
  const run = served.find((s) => s.kind === 'occurrence' && standing(s.id) === 'answered');
  const went = run ? getDb().prepare('SELECT d.channel, d.created_at AS at FROM work w JOIN deliveries d ON d.id = w.result_delivery_id WHERE w.id = ?')
    .get(run.id) as { channel: string; at: string } | undefined : undefined;
  const requests = takenUp(served);
  const prior = went || requests.length === 0 ? undefined : (getDb().prepare(
    `SELECT id, turn_number AS n, recipient, sent_text AS words FROM tool_receipts WHERE agent_id = ? AND created_at >= datetime('now', '-1 day')
        AND tool = ? AND sent_text IS NOT NULL AND turn_number < ? ORDER BY turn_number DESC`,
  ).all(agentId, tool, turn) as Array<{ id: string; n: number; recipient: string | null; words: string }>)
    .map((r) => ({ ...r, words: startOf(wordsBehind(r.id) ?? r.words) }))
    .find((r) => (r.words === text || (r.words.includes(REDACTED_CREDENTIAL) && receiptWords(agentId, r.words) === receiptWords(agentId, text)))
      && recipientIdsMatch(recipient, r.recipient) && requestsTakenUpBy(agentId, r.n).some((a) => requests.includes(a)));
  if (!went && !prior) return null;
  const sent = went ? `This run was already delivered on ${went.channel} at ${renderInstant(went.at) ?? went.at}`
    : `Turn ${prior!.n} already sent this same message to ${recipient} for this request${prior!.words.includes(REDACTED_CREDENTIAL) ? ' (its record leaves credentials out, so it may have held another one)' : ''}`;
  return { why: `${sent}.`, key: `repeat|${identicalCallSignature(tc.name, tc.arguments)}` };
};

/** The recipient rule of a reminder: a turn delivering one reaches whoever asked for it (the owner when no one else did), so a
 *  text to anyone else is held once. A send to the owner is never held: the channel choice is the agent's. */
const reminderLane: SendHold = (tc, { turnCtx }) => {
  const a = (tc.arguments ?? {}) as Record<string, unknown>;
  const recip = String(a.recipient ?? a.to ?? '').trim();
  const addr = turnCtx.address;
  const asker = addr && !addr.isOwner && addr.senderId ? addr : null;
  const who = asker?.name ?? 'the owner';
  if ((tc.name !== 'imessage_send' && tc.name !== 'sms_send') || turnCtx.servedWork?.taskKind !== 'reminder' || !recip
    || isOwnerIMessageRecipient(recip) || (asker !== null && recipientIdsMatch(recip, asker.senderId))) return null;
  return { key: `${tc.name}|${recip}`, why: `This turn is delivering a reminder for ${who}, and "${recip}" is not ${who}. `
    + `Reminders are delivered to whoever asked: write it as your reply (the engine delivers it to ${who} by ${replyChannelWords(addr)}), `
    + `or send to ${who}'s own address. It should go to "${recip}" only if ${who} explicitly asked for this reminder to be delivered there.` };
};

/** Loop protection, never a block: the exact send the owner's Stop cut is warned once, with what became of it, before it is sent again. */
const stopCut: SendHold = (tc, ctx) => {
  const outcome = stopCutOutcome(ctx.agentId, tc, ctx.result.toolCalls);
  const what = outcome === 'finished' ? 'it went, so this same call would send it a second time' : outcome === 'failed' ? 'the Dojo could not confirm it went out' : 'it has not reported back yet';
  return outcome === null ? null : { key: `stop-cut|${identicalCallSignature(tc.name, tc.arguments)}`, why: `This exact message was being sent when the owner pressed Stop, and ${what}.` };
};

/** A helper's send to a person, or its hand-in, asked for in the same answer as reads before it: it reads their results first. */
const readsFirst: SendHold = (tc, ctx) => {
  if (isPrimaryAgent(ctx.agentId) || (outboundChannelForTool(tc.name) === null && toolOpKey(tc.name, tc.arguments) !== 'work_update:hand_in')) return null;
  const calls = ctx.result.toolCalls;
  const n = calls.slice(0, Math.max(0, calls.findIndex((c) => c.id === tc.id))).filter((c) => classifyConcurrency(c.name, c.arguments) === 'safe').length;
  if (n === 0) return null;
  return { key: `reads-first|${identicalCallSignature(tc.name, tc.arguments)}`,
    why: n === 1 ? 'It was written in the same step as a read whose result you had not seen yet; read that result above first.'
      : `It was written in the same step as ${n} reads whose results you had not seen yet; read those results above first.` };
};

/** A template placeholder left in outgoing words. It carries the `g` flag: use it only with `String.prototype.match`, never `.test` or `.exec`. */
const PLACEHOLDER = /\[(?:your|insert|enter|add|fill in|todo|tbd|placeholder|recipient)\b[^\]\n]{0,40}\](?!\()|\[(?:(?:first|last|full|client|customer|company|contact)\s+)?(?:name|company|date|time|address|email|phone(?: number)?|amount|price|link|url|signature|title|location)\](?!\()|\{\{[^{}\n]{1,40}\}\}/gi;

/** A helper's send, call opening or event that emails guests, whose words still hold a template placeholder. */
const placeholderLeft: SendHold = (tc, ctx) => {
  const tool = tc.name.replace(/^user_/, '');
  const args = (tc.arguments ?? {}) as Record<string, unknown>;
  if (isPrimaryAgent(ctx.agentId) || ((tool === 'calendar_create' || tool === 'calendar_create_ms') && sendsAs(tool, args) === null)) return null;
  const words = outboundWordsForTool(tc.name, args);
  const found = [...new Set(words.match(PLACEHOLDER) ?? [])].slice(0, 3);
  if (found.length === 0) return null;
  const one = found.length === 1;
  return { key: `placeholder|${identicalCallSignature(tc.name, tc.arguments)}`, why: `It still holds ${found.map((p) => `"${p}"`).join(', ')}, which look${one ? 's' : ''} like `
    + `${one ? 'a placeholder' : 'placeholders'} left from a template. Put the real ${one ? 'value' : 'values'} in and send it.` };
};

/** A helper's new mail or forward to someone who is not the owner and is on no approved list: it is read over once before it goes. */
const strangerMail: SendHold = (tc, ctx) => {
  const a = (tc.arguments ?? {}) as Record<string, unknown>;
  if (!/^(user_)?(gmail|outlook)_(send|forward)$/.test(tc.name) || isPrimaryAgent(ctx.agentId) || !mayReachOthersOn(ctx.agentId, 'email')) return null;
  const outside = [...new Set(addressesIn([a.to, a.cc, a.bcc]).map(cleanEmailAddress).filter((x): x is string => x !== null)
    .filter((x) => !isHouseholdAddress(x)))].sort();
  if (outside.length === 0) return null;
  return { key: `review|${outside.join(',')}`, why: `This mail goes to ${outside.join(', ')}, who ${outside.length === 1 ? 'is' : 'are'} on none of the Dojo's approved lists, `
    + 'so read it once as they will before it goes: every name, date, time, number and amount in it comes from a message or tool result you can point to; '
    + 'it promises nothing the owner has not agreed to; every attachment it mentions is attached. Change what is wrong and send it.' };
};

/** Every reason to hold a call that speaks to a person, in the order their sentences appear. */
const SEND_HOLDS: readonly SendHold[] = [repeatSend, reminderLane, stopCut, readsFirst, placeholderLeft, strangerMail];

/** One refusal naming every reason that holds this call and has not been shown this turn; the identical call then goes. */
function holdSendOnce(tc: ToolCall, ctx: ExecuteContext, refusedOnceSigs: TurnContext['refusedOnceSigs']): PendingToolResult | null {
  const held = SEND_HOLDS.map((hold) => hold(tc, ctx)).filter((h): h is { why: string; key: string } => h !== null && !refusedOnceSigs.has(h.key));
  if (held.length === 0) return null;
  for (const h of held) refusedOnceSigs.add(h.key);
  const verb = toolOpKey(tc.name, tc.arguments) === 'work_update:hand_in' ? ['handed in', 'be handed in']
    : /^(user_)?calendar_create(_ms)?$/.test(tc.name) ? ['created', 'be created'] : ['sent', 'go'];
  return { toolCallId: tc.id, name: tc.name, isError: true,
    content: `${NOTHING_RAN} Not ${verb[0]}. ${held.map((h) => h.why).join(' ')} If it should go as it is, repeat the exact same call now and it will ${verb[1]}.` };
}

/** "Never mind", with no model: in a turn on the owner's new message, the main agent's first message (not a new job)
 *  to a helper still working another of their requests is held once, naming that request and both ways on. */
function neverMindHold(agentId: string, tc: ToolCall, turnCtx: TurnContext, refusedOnceSigs: TurnContext['refusedOnceSigs']): PendingToolResult | null {
  const a = (tc.arguments ?? {}) as Record<string, unknown>;
  if (tc.name !== 'send_to_agent' || String(a.intent).toUpperCase() === 'ASSIGN' || !isPrimaryAgent(agentId) || turnCtx.root?.kind !== 'ask'
    || !turnCtx.address?.isOwner || refusedOnceSigs.has('never-mind')) return null;
  const helper = resolveAgentRef(String(a.agent ?? ''));
  const other = helper.ok ? (getDb().prepare(`SELECT a.id, a.title, m.* FROM work p JOIN work a ON a.id = p.parent_id AND a.kind = 'ask' AND a.id <> ?
      AND a.state IN ('blocked', 'claimed', 'open') JOIN (SELECT id AS mid, ${ROW_COLS} FROM messages) m ON m.mid = a.root_id
    WHERE p.root_kind = 'a2a_thread' AND p.agent_id = ? AND p.assignee_agent = ? AND p.state IN ('open', 'claimed', 'blocked') ORDER BY p.opened_at DESC`)
    .all(`ask:${turnCtx.root.id}`, agentId, helper.id) as Array<Parameters<typeof ownerWords>[0] & { id: string; title: string | null }>).find((r) => ownerWords(r, 0) !== null) : undefined;
  if (!other) return null;
  refusedOnceSigs.add('never-mind');
  return { toolCallId: tc.id, name: tc.name, isError: true, content: `${NOTHING_RAN} Not sent: ${String(a.agent)} is still working on the owner's earlier request ${other.title ? `"${other.title}" ` : ''}[${other.id}]. `
    + `To pass your message on, send it again and it will go; only if the owner called that request off, end it with work_close_request(id="${other.id}", disposition="dropped", note=<their exact words>).` };
}

/** `refusal` non-null means the call does NOT run and this is its result. */
export function runRefusalGates(
  state: AgentTurnState,
  tc: ToolCall,
  ctx: ExecuteContext,
): { state: AgentTurnState; refusal: PendingToolResult | null } {
  const { agentId, turnNumber, turnCtx } = ctx;
  const { refusedOnceSigs } = turnCtx;
  refusedOnceSigs.answer = ctx.result.toolCalls;   // every once-key, here or in the tool, is counted against this answer

  const past = pastTheAnswersRoom(tc, ctx.result);
  if (past) return { state, refusal: past };
  // The start-line hold, once per turn: a person who has heard nothing gets the line before this pass's work runs, if it can run.
  if (turnCtx.startAckSteersInjected === 2 && !turnCtx.toolPhaseEndedByRepeats && turnCtx.startAckSteerInjectedAtLoop === state.loopCount
      && !turnCtx.engineStartAckDeliveredThisTurn && !turnCtx.heldLine && !personShownALineThisTurn(agentId, turnNumber)) {
    turnCtx.callsHeldForLine = '';
    return { state, refusal: { toolCallId: tc.id, name: tc.name, isError: true, content:
      `${NOTHING_RAN} ${userWords(turnCtx.address, true)} has heard nothing from you yet. Write your one line to them first, as plain text, then make the calls again.` } };
  }
  const quoted = besideWords(tc, refusedOnceSigs);
  if (quoted) return { state, refusal: quoted };
  const warning = hurdle(agentId, tc, refusedOnceSigs);
  if (warning) return { state, refusal: warning };
  const loop = routineMakesRoutine(tc, turnCtx, refusedOnceSigs);
  if (loop) return { state, refusal: loop };
  const techniqueRefusal = techniqueChangeGate(agentId, tc.name, (tc.arguments ?? {}) as Record<string, unknown>, refusedOnceSigs);
  if (techniqueRefusal) return { state, refusal: { toolCallId: tc.id, name: tc.name, isError: true, content: techniqueRefusal } };
  const held = holdSendOnce(tc, ctx, refusedOnceSigs) ?? neverMindHold(agentId, tc, turnCtx, refusedOnceSigs);
  if (held) return { state, refusal: held };

  // Hoarding advisory, never a block: after many unscaffolded heavy loads with context near compaction,
  // nudge once to write sources down before compaction summarizes them. Skip the call that structures.
  if (
    !state.structuringToolCalledThisTurn &&
    !steerFired(state.steerQueue, 'hoarding-advisory') &&
    !isStructuringTool(tc.name, tc.arguments) &&
    state.heavyLoadsThisTurn >= LOADING_GATE_THRESHOLD &&
    state.lastContextRatio >= 0.85
  ) {
    const nudge = (
      `[Engine hint: you've pulled ${state.heavyLoadsThisTurn} sources into context this turn and ` +
      `memory is about ${(state.lastContextRatio * 100).toFixed(0)}% full. Compaction may soon summarize ` +
      `the older ones, and a deliverable written from a summary rather than the source can drift. If there ` +
      `are facts here you'll rely on, jot them into scratchpad_set / a file_write / a tracker note now so ` +
      `they survive. This is advice, not a block, keep going.]`
    );
    // Sent as an engine steer so the model sees it (the assembler strips a role='system' row); the
    // queue's `hoarding-advisory` latch keeps it to once per turn.
    state = persistEngineSteer(
      state,
      { agentId, content: nudge, turnNumber, floor: 'hoarding-advisory', atLoop: state.loopCount },
      { broadcast },
    );
    logger.info('v2: hoarding advisory nudged (non-blocking)', {
      agentId, tool: tc.name, heavyLoads: state.heavyLoadsThisTurn, ratio: state.lastContextRatio,
    }, agentId);
    // Fall through: the tool executes normally. No refusal.
  }
  return { state, refusal: null };
}
