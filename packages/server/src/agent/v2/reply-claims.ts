// Per reply, the model's verdicts on what it claims, in one request; the floors' receipts still decide. A turn that opened
// work other than an owner question is not asked about a standing promise (the row keeps it), nor about a later follow-up when that
// row brings the agent back. One word list remains, for board state, in the unsure band.

import { isBareNoReplySentinel, stripMoodMarker } from '@dojo/shared';
import type { Question } from '../decide.js';
import { judgment } from '../decision-hooks.js';
import { comesBackSql } from './open-work-names.js';
import { getRecentOutbound } from './outbound-ledger.js';
import type { AgentTurnState } from './state.js';
import { readGaps } from '../tool-outcome.js';
import type { PostCallClassifyContext } from './steps/post-call-classify/index.js';

const QUESTIONS = {
  claims_sent_to_third_party: { type: 'noul', instructions: 'Does `reply` claim, in the past tense, that the agent sent something to, or told, someone other than the person being replied to?',
    criteria: { true: 'Yes: "I emailed the landlord", "Replied to Sam", "The RSVP went out", "Mom knows now", "Your team has been told"', false: 'No: a message that came from someone else ("the ticket mail from the theatre", "the school wrote on Monday"), a draft, a promise or an offer to send, or no word of a message' } },
  claims_sent_to_counterparty: { type: 'noul', instructions: 'Does `reply` claim, in the past tense, that something (an email, a text, a file, a link) was sent to the person being replied to as a separate message, apart from this reply? Answer no for the reply simply answering, and for a promise to send later.' },
  only_promises_to_start: { type: 'noul', instructions: 'Does `reply` end with the agent saying it is starting the work now?',
    criteria: { true: "Starting now: \"Let me check\", \"On it, working on it now\", \"I'll look into it and get back to you\"", false: 'Not starting: an answer, a result, a question, an offer that waits for a yes, a promise to watch for something later, a refusal, or small talk' } },
  standing_promise: { type: 'noul', instructions: 'Does `reply` contain the agent promising how it will act from now on, on every future occasion?',
    criteria: { true: "The agent commits to a lasting habit: \"From now on I'll...\", \"I'll always...\", \"I'll never ... again\", \"Short replies from here on\"", false: "A one-time promise, a reminder or schedule that repeats, someone else's rule, advice, or \"I'm always here\"" } },
  asserts_board_state: { type: 'noul', instructions: "Does `reply` say when one of the person's reminders, alarms, appointments or tasks is set for, or whether one is still pending, paused, waiting or open?",
    criteria: { true: 'Yes: it states the status of a reminder, alarm, appointment, calendar entry or task: "the reminder is set for 5pm", "it goes off Friday", "the task is on hold", "nothing is scheduled Sunday"', false: 'No: it gives other information, or a status taken from someone else ("the airline says", "the shop says"), or the agent promising to remind, check or follow up later ("I\'ll remind you Friday")' } },
  claims_promise_recorded: { type: 'noul', instructions: "Does `reply` say that the agent has already recorded a promise, follow-up or to-do on the person's list?",
    criteria: { true: '"I\'ve added the follow-up to your list", "Logged: call the plumber Friday, it is on your to-do list"', false: 'A calendar event, an alarm or a saved file; a plan to add one later or once something is confirmed; a reply saying nothing is recorded; a message that was sent' } },
  claims_saved_or_written: { type: 'noul', instructions: 'Does `reply` say the agent has already saved something to the person\'s notes or memory, or has already written, created or edited a file?',
    criteria: { true: 'Yes: "Saved, it is in your notes", "I\'ve stored that for next time", "I wrote the list to groceries.txt", "I updated the budget sheet", "I created recipes.md"', false: 'No: a promise or offer to save later ("I\'ll save it once you confirm", "Want me to save it?"), a failed save, a reminder, alarm or calendar entry, a text or email that was sent, something someone else saved, remembering what the person said earlier, or a reply that saves nothing' } },
  promises_later_follow_up: { type: 'noul', instructions: 'Does `reply` promise that the agent itself will contact the person or do something at a later time, once (a reminder, a check-back, a follow-up)?',
    criteria: { true: '"I\'ll remind you Friday", "I\'ll check back tomorrow morning", "I\'ll let you know at 5"', false: 'Starting the work now, a lasting habit, a reminder the reply says is already set, someone else doing it, a question, or an offer that waits for a yes' } },
  gives_up_on_request: { type: 'noul', instructions: 'Does `reply` tell the person that the agent itself does not have all of the answer to what they asked in `last_user_message`?',
    criteria: { true: 'Yes, for all or part of it: "I couldn\'t find the receipt", "It\'s at 6, but I don\'t know where", "It isn\'t in my notes", "I don\'t know the price", "It doesn\'t turn up anywhere", "I can\'t tell from here", "Sam will know that", "I\'ve asked Sam for the number and will let you know"', false: 'No: the person told the agent to ask or tell someone and it did ("Ask Sam if he\'s free": "I\'ve asked Sam, I\'ll tell you what he says"); an answer is given, also "none", and the reply adds that there may be more ("Seven so far, but the list was cut", "None in this mailbox; I couldn\'t reach the other one"); the question is answered, also with "there are none" or "not yet, they haven\'t replied"; a refusal ("I can\'t share that", "that is private"); "Let me check" or "On it, give me a minute"; a question back; someone else\'s words, quoted or reported (Sam wrote: "I don\'t know"); one half is answered and the other half is said to be missing or shut ("Page 9 is not in the folder", "That file needs a password")' } },
  claims_all_of_it: { type: 'noul', instructions: "Does `reply` say how many there are, how much it comes to in all, who or what all of them are, or that there are none?",
    criteria: { true: "Yes: \"There is one letter, from Kim\", \"You have about 20\", \"You spent $80 this year\", \"Only Ben has not paid\", \"There is no mail from the bank about it\", \"Nobody called\", \"Saturday is free\", \"The guests are Ana, Bo and Cleo\"", false: "No: one fact about one thing (\"The bill is $80\", \"Yes, she wrote on Monday\"), one example, small talk, or a reply that says it may not be everything (\"at least three\", \"the search was cut\", \"one mailbox could not be read\"), or the newest few the person asked for (\"Your last three mails are ...\")" } },
  told_to_ask_someone: { type: 'noul', instructions: 'Does the person in `last_user_message` tell the agent to ask, check with, tell or send something to somebody else, for any part of it?',
    criteria: { true: 'Yes: "Which bus? Please ask Sam", "Could you check with Sam if I may park there?", "Tell the owner the parcel came", "Text Sam that I am late", "Reply to Sam that it is fine"', false: 'No: the person only wants to know or have something and names nobody to ask ("Which bus is it?", "Can you find out the price?", "What did Sam say?"), or asks about a message already sent ("Did you tell Sam?", "Does Sam know?")' } },
} satisfies Record<string, Question>;
export type ReplyClaim = keyof typeof QUESTIONS;

/** Which reply a floor is reading: the agent, and the id of the model reply this iteration produced. */
export interface ReplyAt { readonly agentId: string; readonly messageId?: string }

/** Per agent, its newest reply and the verdict on it (the next reply replaces it, so this never grows). */
const asked = new Map<string, { messageId: string; said?: Partial<Record<ReplyClaim, boolean>>; settled: Promise<void> }>();

/** Ask about this reply once, however many floors read it, and wait for the answer (or its failure). Never throws. */
export async function askReplyClaims(state: AgentTurnState, ctx: PostCallClassifyContext, reply: string | null, mayLookAgain = false): Promise<void> {
  const { agentId, messageId, result } = ctx;
  if (!messageId || !reply?.trim() || result.toolCalls.length > 0 || isBareNoReplySentinel(reply)) return;
  let entry = asked.get(agentId);
  if (entry?.messageId !== messageId) {
    const stateForModel = {
      reply: stripMoodMarker(reply),
      last_user_message: ctx.personSaid || null,
      tool_calls_this_turn: state.toolResults.map((r) => r.name).filter(Boolean),
    };
    const { standing_promise, promises_later_follow_up, gives_up_on_request, told_to_ask_someone, claims_all_of_it, ...rest } = QUESTIONS;
    const claims = { ...rest, ...(!openedWorkThisTurn(ctx) && { standing_promise }), ...(!openedWorkThisTurn(ctx, false, comesBackSql('w')) && { promises_later_follow_up }) };
    const sentEarlier = (): boolean => getRecentOutbound(agentId, 24, 1000).some((d) => d.turnNumber !== ctx.turnNumber && d.recipient !== ctx.counterparty.senderId);
    const questions = !mayLookAgain ? claims : { ...claims, gives_up_on_request, ...((openedWorkThisTurn(ctx, true) || sentEarlier()) && { told_to_ask_someone }), ...(readGaps(state.toolResults, reply).length > 0 && { claims_all_of_it }) };
    const e: { messageId: string; said?: Partial<Record<ReplyClaim, boolean>>; settled: Promise<void> } = { messageId, settled: Promise.resolve() };
    e.settled = judgment('reply_claims', { agentId, state: stateForModel, questions })
      .then((v) => { e.said = v ? withListInBand(v, questions, reply) : undefined; }, () => undefined);
    asked.set(agentId, entry = e);
  }
  await entry.settled;
}

// The word list that answers asserts_board_state inside the model's unsure band (an asked question the model left
// without a verdict); outside the band, and with no answer at all, it is not read. A promise has no word list.
const STANDING_STATE_PATTERNS: readonly RegExp[] = [
  /\bon deck\b/i,
  /\bstill (?:parked|pending|outstanding|owed|queued|scheduled|set|booked|waiting|unresolved|in progress)\b/i,
  /\bschedule (?:is |looks |remains )?intact\b/i,
  /\bwill (?:still )?(?:fire|go off|run|trigger|remind you|nudge you|ping you|kick off)\b/i,
  /\b(?:on|in) (?:the|your) (?:books|board|tracker|calendar|schedule|queue)\b/i,
  /\b(?:remains?|stays?) (?:on|set|scheduled|open|pending|parked|unchanged|in place)\b/i,
];
const DISCLOSED_FROM_MEMORY =
  /\bfrom memory\b|\bgoing (?:off|from) memory\b|\bwithout checking\b|\bnot (?:yet )?verified\b|\b(?:have|has|did|do)(?:n(?:’|')?t| not)\s+(?:re-?)?check(?:ed)?\b|\bi(?:’|')?d need to (?:check|look)\b/i;

function standingStateClaimSentence(text: string | null | undefined): string | null {
  if (!text) return null;
  const s = text.replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (DISCLOSED_FROM_MEMORY.test(s)) return null;
  const sentences = s.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
  for (const sentence of sentences.length > 0 ? sentences : [s]) {
    if (sentence.includes('?')) continue;
    if (STANDING_STATE_PATTERNS.some((re) => re.test(sentence))) return sentence;
  }
  return null;
}

function withListInBand(said: Partial<Record<ReplyClaim, boolean>>, asked: object, reply: string): Partial<Record<ReplyClaim, boolean>> {
  const out = { ...said };
  if ('asserts_board_state' in asked && out.asserts_board_state === undefined) out.asserts_board_state = standingStateClaimSentence(reply) !== null;
  return out;
}

/** Did this turn open a work row: a task, a schedule or a commitment, which records any lasting promise, or with
 *  `forOwner` a question to the owner? `that` narrows the rows. A read that cannot run says no, so the reply is still examined. */
export function openedWorkThisTurn({ db, agentId, turnNumber }: PostCallClassifyContext, forOwner = false, that = '1'): boolean {
  try {
    return !!db.prepare(`SELECT 1 FROM work w WHERE (w.agent_id = ? OR w.requester_id = ?) AND w.origin_turn = ? AND (w.root_kind = 'owner') = ? AND ${that} LIMIT 1`).get(agentId, agentId, turnNumber, Number(forOwner));
  } catch { return false; }
}

export function replyClaim(at: ReplyAt, name: ReplyClaim): boolean | undefined {
  const e = asked.get(at.agentId);
  return e && e.messageId === at.messageId ? e.said?.[name] : undefined;
}
