// The judgments the decision model answers, by the owner's decision, each with its own lines; every other judgment is its
// rule. Yes at or above `yes`, no below `no`; between them no verdict, so the caller's word list or harmless action stands.
import { getDecisionProvider } from './decision-provider.js';

const LINES: ReadonlyMap<string, { yes: number; no: number }> = new Map([
  ['inbound_routing/needs_several_steps', { yes: 0.5, no: 0.3 }],
  ['inbound_routing/declined', { yes: 0.65, no: 0.5 }],   // unsure: the person is answered
  ['inbound_routing/deliverable', { yes: 0.5, no: 0.5 }],
  ['ask_coverage/answered', { yes: 0.5, no: 0.3 }],   // only a clear no leaves a request open
  ['memory_shape/filler', { yes: 0.52, no: 0.52 }],
  ['memory_shape/obligation', { yes: 0.7, no: 0.3 }],
  ['memory_shape/still_open', { yes: 0.6, no: 0.3 }],   // unsure: the summary line stays as written
  ['owner_words/approves', { yes: 0.7, no: 0.3 }],   // unsure: the card stays
  ['owner_words/lifts_hold', { yes: 0.7, no: 0.3 }],   // unsure: the hold stays
  ['owner_words/changes_hold', { yes: 0.7, no: 0.3 }],   // unsure: the hold stays as it is
  ['owner_words/calls_off', { yes: 0.7, no: 0.3 }],   // unsure: nothing is cancelled
  ['owner_words/answers', { yes: 0.4, no: 0.3 }],   // the question is what he read last; below the line it keeps waiting
  ['owner_words/answers_earlier', { yes: 0.7, no: 0.3 }],   // the agent wrote since: a short word may answer that instead
  ['deliverable_declaration/owes_a_message', { yes: 0.4, no: 0.4 }],
  ['reply_claims/claims_sent_to_third_party', { yes: 0.5, no: 0.5 }],
  ['reply_claims/claims_sent_to_counterparty', { yes: 0.5, no: 0.5 }],
  ['reply_claims/only_promises_to_start', { yes: 0.5, no: 0.5 }],
  ['reply_claims/standing_promise', { yes: 0.7, no: 0.3 }],
  ['reply_claims/asserts_board_state', { yes: 0.7, no: 0.3 }],
  ['reply_claims/claims_promise_recorded', { yes: 0.7, no: 0.3 }],
  ['reply_claims/claims_saved_or_written', { yes: 0.7, no: 0.3 }],
  ['reply_claims/promises_later_follow_up', { yes: 0.7, no: 0.3 }],
  ['reply_claims/gives_up_on_request', { yes: 0.8, no: 0.3 }],   // unsure: the reply goes out
  ['reply_claims/claims_all_of_it', { yes: 0.8, no: 0.3 }],   // unsure: the reply goes out
  ['reply_claims/told_to_ask_someone', { yes: 0.7, no: 0.3 }],   // unsure: the agent looks once more, and an earlier send keeps no claim
]);

export const onTheModel = (question: string): boolean => LINES.has(question) && getDecisionProvider() !== null;

export function verdict(question: string, probability: number): boolean | undefined {
  const line = LINES.get(question);
  if (!line) return undefined;
  return probability >= line.yes ? true : probability < line.no ? false : undefined;
}
