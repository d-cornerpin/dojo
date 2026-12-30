// Floors that read the reply itself: the truth guards (the reply asserts X, the ledger says not-X),
// the cross-turn near-duplicate hold, the long text reply hold and the inline choice question hold.

import path from 'node:path';
import { openBoardTitlesBefore } from '../../open-work-names.js';
import { createLogger } from '../../../../logger.js';
import { advance, type AgentTurnState } from '../../state.js';
import { mayExamine, mayHold, steerPriority, type SteerFloorId } from '../../steer-queue.js';
import { channelLabel, findRecentDeliveriesKeyed, relativeTimeAgo } from '../../outbound-ledger.js';
import { isNearDuplicateText } from '../../classifiers/loop.js';
import { classifyConcurrency } from '../../classifiers/concurrency.js';
import { detectDeliveryDenial } from '../../classifiers/grounding.js';
import { claimedSendSteer, decideClaimedSend } from '../../claimed-delivery.js';
import { decideRefusedDelivery, refusedDeliverySteer } from '../../refused-delivery.js';
import { decideUncommittedPromise, openedBoardWorkSince, uncommittedPromiseSteer } from '../../recorded-commitment.js';
import { askReplyClaims, openedWorkThisTurn, replyClaim } from '../../reply-claims.js';
import { tsToMs } from '../../../../work/tracker-view.js';
import { findToolResult } from '../../../../memory/kept-results.js';
import { SMS_PART_CHARS } from '../../../../twilio/client.js';
import { callerEffects } from '../../../tools/gates.js';
import { readGaps } from '../../../tool-outcome.js';
import { tookBack } from '../../../surface/late.js';
import { changesSomething, effectsFor } from '../../../tools/registry.js';
import { EFFECT_FROM_ARGS, isPreview } from '../../../tools/types.js';
import { resolveHomePath } from '../../../path-resolve.js';
import { channelOfSendTool, fenceMarkedSpan, isBareNoReplySentinel, offeredChoices } from '@dojo/shared';
import { fileHandoverWords } from '../../turn-address.js';
import { onLiveCall } from '../../forced-reply.js';
import { CHOICES_RULE } from '../../../../prompt/assembler.js';
import { proceed, type StepOutcome } from '../step-outcome.js';
import { turnWindow } from './job-turn-end.js';
import { holdAndSteer } from './closeout-floors.js';
import type { PostCallClassifyContext, PostCallScratch } from './index.js';

const logger = createLogger('v2-loop');

// The truth guards: one prologue, one loop, one exit, sorted by STEER_PRECEDENCE so the order cannot
// drift from the table. Each record keeps its own extra gate, latch position, decision and steer.

/** What a guard files when it fires: the steer's content, and its latch key if it is keyed. */
export interface TruthGuardVerdict {
  readonly content: string;
  readonly key?: string;
}

/** One truth guard: the floor it speaks as, the gate beyond the shared prologue, and its
 *  decision. `decide` returns null when the ledger answers and the guard stands down. */
export interface TruthGuard {
  readonly floor: SteerFloorId;
  readonly gate?: (state: AgentTurnState, ctx: PostCallClassifyContext, reply: string) => boolean;
  readonly decide: (
    state: AgentTurnState,
    ctx: PostCallClassifyContext,
    reply: string,
  ) => TruthGuardVerdict | null;
}

const norm = (s: string): string => s.toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();

/** Quoted spans of 8 words or more, normalised; code is never a quotation, and an elision splits a span. */
function quotedSpans(text: string): string[] {
  const prose = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  return [...prose.matchAll(/["“]([^"“”\n]+)["”]/g)].map((m) => m[1])
    .concat(prose.split('\n').filter((l) => l.startsWith('> ')).map((l) => l.slice(2)))
    .flatMap((s) => s.split(/\[\.\.\.\]|\.\.\.|…/))
    .map((s) => norm(s).replace(/^[\s.,;:!?'"()-]+|[\s.,;:!?'"()-]+$/g, ''))
    .filter((s) => s.split(' ').length >= 8);
}

/** The saves into the Dojo's own books, which are no change in the world: a memory, a contact, a login, an entry on the task list. */
const SAVES_BY_NAME: ReadonlySet<string> = new Set([
  'vault_remember', 'vault_update', 'contact_remember', 'contact_update', 'credential_add', 'credential_update', 'work_open',
]);

/** Whether a later write made good a failed one: the same path, a file inside it when a folder was named, or
 *  the full form of a path that was not absolute. */
const landedOn = (failed: string, written: string): boolean =>
  `${resolveHomePath(written)}/`.startsWith(`${resolveHomePath(failed).replace(/\/+$/, '')}/`)
  || (!path.isAbsolute(failed) && resolveHomePath(written).endsWith(`/${failed}`));

/** Was anything saved this turn: something stored in the Dojo's own books, a file fetched to a place the call
 *  can name, or any change that is not a send. A read that fails counts as a save, so the floor never accuses on a missing answer. */
function savedThisTurn(state: AgentTurnState, ctx: PostCallClassifyContext): boolean {
  const saved = state.toolResults.some((r) => !r.isError && (SAVES_BY_NAME.has(r.name)
    || (channelOfSendTool(r.name) === null
      && (changesSomething(r.name, r.arguments) || effectsFor(r.name)?.some((e) => e.aside && e.kind === 'fs_write' && e.from.startsWith(EFFECT_FROM_ARGS))))));
  if (saved) return true;
  try {
    return !!ctx.db.prepare('SELECT 1 FROM vault_entries WHERE agent_id = ? AND created_at >= ? LIMIT 1').get(ctx.agentId, ctx.turnStartedAt);
  } catch { return true; }
}

const claimsAll = (ctx: PostCallClassifyContext): boolean => replyClaim(ctx, 'claims_all_of_it') === true;

const TRUTH_GUARD_SET: TruthGuard[] = [
  // A claimed send with no send for this request: the decision model's verdict plus the ledger. One steer per row.
  {
    floor: 'ungrounded-claim',
    decide: (state, ctx, reply) => {
      const { agentId, counterparty, turnNumber, turnCtx } = ctx;
      const claim = decideClaimedSend({
        agentId, turnNumber,
        claimsSend: { thirdParty: replyClaim(ctx, 'claims_sent_to_third_party'), counterparty: replyClaim(ctx, 'claims_sent_to_counterparty') },
        ordersSend: replyClaim(ctx, 'told_to_ask_someone'), said: `${reply}\n${ctx.personSaid}`,
        counterpartyId: counterparty.kind === 'user' ? counterparty.senderId : null,
        counterpartyIsOwner: counterparty.kind === 'user' && counterparty.relation === 'owner',
        request: turnCtx.root?.kind === 'ask' ? turnCtx.root.id : null,
        turnStartedMs: tsToMs(ctx.turnStartedAt) ?? Date.now(),
      });
      if (!claim || !mayHold(state.steerQueue, 'ungrounded-claim', claim.latchKey)) return null;
      logger.info('v2 claimed-send floor fired, re-entering', { agentId, latchKey: claim.latchKey }, agentId);
      return { content: claimedSendSteer(claim), key: claim.latchKey };
    },
  },

  // Denial direction: the reply may deny a delivery the receipt ledger holds. Detection is generous and the
  // receipt may be of another matter, so the steer states the record and lets the agent decide.
  {
    floor: 'delivery-denial',
    decide: (_state, ctx, reply) => {
      const { agentId } = ctx;
      const denial = detectDeliveryDenial({ responseText: reply });
      if (!denial.denied) return null;
      // Named recipient: 24h window; bare "not yet": 1h, so an unrelated older send cannot ground it.
      const matches = denial.recipient
        ? findRecentDeliveriesKeyed(agentId, denial.recipient, 24)
        : findRecentDeliveriesKeyed(agentId, null, 1);
      const receipt = matches[0];
      if (!receipt) return null;
      const who = receipt.recipient ?? denial.recipient ?? 'them';
      logger.info('v2 delivery-denial guard fired, receipt contradicts denial, re-entering', {
        agentId, recipient: who, channel: receipt.channel,
      }, agentId);
      return {
        content:
          `[Engine receipt: the record shows ${channelLabel(receipt.channel)} to ${who} ${relativeTimeAgo(receipt.createdAt)}. `
          + `If your reply is about that send, correct it and do not re-send; otherwise write your reply again as it was.]`,
      };
    },
  },

  // Failed save: every vault_remember this turn rejected, or a named file write that failed with no later success on its path.
  {
    floor: 'failed-save-claim',
    decide: (state, ctx) => {
      const { agentId } = ctx;
      // Calls sent back for a line are no failures: they are made again in this turn, and its answer is checked for them.
      const results = ctx.turnCtx.callsHeldForLine === '' ? [] : state.toolResults;
      const vaultRemembers = results.filter((r) => r.name === 'vault_remember');
      const rejected = vaultRemembers.filter((r) => r.isError).length;
      const succeeded = vaultRemembers.filter((r) => !r.isError).length;
      const writes = results.filter((r) => typeof r.arguments?.path === 'string'
        && callerEffects(r.name, 'fs_write').some((e) => e.from === 'args.path'));
      const failed = [...new Map(writes.filter((r, i) => r.isError && !writes.slice(i + 1).some((l) => !l.isError
        && landedOn(String(r.arguments!.path), String(l.arguments!.path)) && !isPreview(l.name, l.arguments))).map((r) => [String(r.arguments!.path), r])).values()];
      const vault = succeeded === 0 && rejected >= 1;
      const claimsSave = replyClaim(ctx, 'claims_saved_or_written') === true;
      if (!vault && failed.length === 0 && !claimsSave) return null;
      if (vault || failed.length > 0) {
        logger.info('v2 save-claim floor fired: a save or a file write failed this turn, re-entering', {
          agentId, rejected, failedWrites: failed.length,
        }, agentId);
        const vaultLine = `All ${rejected} vault_remember call${rejected === 1 ? '' : 's'} this turn `
          + `${rejected === 1 ? 'was' : 'were'} REJECTED and nothing was stored. Either retry with the correction the tool `
          + `gave you, or tell the counterpart truthfully that it is not saved yet. Do not claim it was saved.`;
        const fileLine = `${failed.length} file write${failed.length === 1 ? '' : 's'} this turn FAILED and nothing later fixed them: `
          + `${failed.map((r) => `${r.arguments!.path} (${r.content.split('\n')[0].slice(0, 120)})`).join('; ')}. If your reply says the file is done or `
          + `changed, correct it: retry with the fix the tool gave, or tell the counterpart plainly what was not written.`;
        return { content: `[System: ${[vault ? vaultLine : '', failed.length > 0 ? fileLine : ''].filter(Boolean).join(' ')}]` };
      }
      // The reply says something was saved or written, and this turn made none: a steer, never a block.
      if (savedThisTurn(state, ctx)) return null;
      logger.info('v2 save-claim floor fired: the reply claims a save this turn made none, re-entering', { agentId }, agentId);
      return {
        content: '[System: your reply says something was saved or written, and nothing was saved this turn. '
          + 'If it was saved in an earlier turn, say so; otherwise save it now, or tell the person plainly that it is not saved.]',
      };
    },
  },

  // Uncommitted promise: the reply says a commitment is recorded and the ledger has nothing from this
  // turn; across turns the ledger is the latch. It must run here, before the turn-ending floors.
  {
    floor: 'uncommitted-promise',
    gate: (_state, ctx) => ctx.counterparty.kind === 'user',
    decide: (state, ctx, reply) => {
      const { agentId, turnNumber, turnStartedAt } = ctx;
      const turnStartedAtMs = tsToMs(turnStartedAt) ?? 0;
      const promise = decideUncommittedPromise({
        agentId,
        responseText: reply,
        claimed: replyClaim(ctx, 'claims_promise_recorded'),
        // Cumulative tool activity, as above; `result.toolCalls` is empty by the shared gate.
        toolResultsThisTurn: state.toolResults,
        openedWorkThisTurn: () => openedBoardWorkSince(agentId, turnStartedAtMs),
        openBoardTitles: () => openBoardTitlesBefore(agentId, Date.now()),
      });
      if (!promise.fires) {
        logger.info('v2 uncommitted-promise floor stood down; the ledger answered', {
          agentId, turnNumber, reason: promise.reason,
        }, agentId);
        return null;
      }
      logger.info('v2 uncommitted-promise floor fired: the reply claims a recorded commitment the ledger does not hold, re-entering', {
        agentId, turnNumber, wentToMemory: promise.wentToMemory,
      }, agentId);
      return { content: uncommittedPromiseSteer(promise) };
    },
  },

  // A delivery claimed in a turn whose report tool refused it; `dojo_report` writes no deliveries row,
  // so only this turn's tool record can refute it.
  {
    floor: 'false-delivery-claim',
    gate: (_state, ctx) => ctx.turnCtx.callsHeldForLine !== '',
    decide: (state, ctx) => {
      const refused = decideRefusedDelivery(state.toolResults);
      if (!refused) return null;
      logger.info('v2 false-delivery-claim floor fired: every report call this turn was refused, re-entering', {
        agentId: ctx.agentId, refused: refused.refused,
      }, ctx.agentId);
      return { content: refusedDeliverySteer(refused) };
    },
  },

  // A quotation of 8 words or more that nothing read this turn contains; the person's own words and what the agent
  // wrote may be quoted too, never what it only asked a read for.
  {
    floor: 'unsourced-quote',
    gate: (state) => state.toolResults.some((r) => !r.isError && classifyConcurrency(r.name, r.arguments) === 'safe'),
    decide: (state, ctx, reply) => {
      const sent = state.toolResults.filter((r) => classifyConcurrency(r.name, r.arguments) !== 'safe').flatMap((r) => Object.values(r.arguments ?? {}).filter((v): v is string => typeof v === 'string'));
      // A result that came back as a pointer to an identical earlier call is read as that call was.
      const sources = [...state.toolResults.map((r) => r.keptWhole ?? (r.sameAs && findToolResult(ctx.agentId, r.sameAs)?.content) ?? r.content), ...sent, ctx.lastUserMessageContent ?? ''].map(norm);
      const span = quotedSpans(reply).find((s) => !sources.some((source) => source.includes(s)));
      if (!span) return null;
      logger.info('v2 unsourced-quote floor fired: the reply quotes words nothing read this turn contains, re-entering', { agentId: ctx.agentId }, ctx.agentId);
      return {
        content: `[System: your reply puts these words in quotation marks: "${span.slice(0, 120)}", but nothing you read this turn `
          + 'contains them. Quote the source exactly, or say it in your own words without quotation marks.]',
      };
    },
  },

  // One more look: a reply that gives up on an answer, or counts, totals or rules out what this turn read only in part, goes
  // back once with what the turn did; written again or met with silence, it goes out. Told to ask somebody and it did: no give-up.
  {
    floor: 'one-more-look',
    gate: (state, ctx) => (claimsAll(ctx) || (replyClaim(ctx, 'gives_up_on_request') === true && !(replyClaim(ctx, 'told_to_ask_someone') === true && openedWorkThisTurn(ctx, true))))
      && turnWindow(state, ctx.agentId, 1) !== 'checkpoint',
    decide: (state, ctx, reply) => {
      const tried = new Map<string, { calls: number; failed: number }>();
      for (const r of state.toolResults) {
        const t = tried.get(r.name) ?? { calls: 0, failed: 0 };
        tried.set(r.name, { calls: t.calls + 1, failed: t.failed + (r.isError ? 1 : 0) });
      }
      const list = [...tried].map(([name, t]) => `${name} (${t.calls} ${t.calls === 1 ? 'call' : 'calls'}, ${t.failed} failed)`).join(', ');
      const why = claimsAll(ctx)
        ? `gives a count, a total, a whole list or a "none", and this turn did not read everything. ${readGaps(state.toolResults, reply).join(' | ')}`
        : 'reads as giving up on all or part of an answer.';
      return { content: `[Engine: your reply ${why} Tool calls this turn: ${list || 'none'}. `
        + 'If a place you have not looked could hold the answer, look there now and then answer; what you still have not seen, say so. Do not send or ask anything a second time. '
        + 'If the person wants you to stop, or there is nowhere left to look, or the reply is right, write it again unchanged or end the turn with [no-reply]: either sends it as written.]' };
    },
  },
];

export const TRUTH_GUARDS: readonly TruthGuard[] = Object.freeze(
  TRUTH_GUARD_SET.sort((a, b) => steerPriority(a.floor) - steerPriority(b.floor)),
);

/** The first question sentence whose options run together in one sentence: three or more parts, comma
 *  separated and ending "or" before the "?" ("X, Y, or Z?"). Null when no sentence asks that way. */
function inlineChoiceQuestion(text: string): string | null {
  const joined = text.split('\n').join(' ');
  for (const sentence of joined.split(/(?<=[.!?])\s+/)) {
    if (sentence.trimEnd().endsWith('?') && /[^,?\n]+(?:,[^,?\n]+)+,\s+or\s+[^,?\n]+\?/.test(sentence)) return sentence.trim();
  }
  return null;
}

/** The floors that read the reply's own words against the ledger. */
export async function runReplyFloors(
  state: AgentTurnState,
  ctx: PostCallClassifyContext,
  sc: PostCallScratch,
): Promise<StepOutcome> {
  const { agentId, db, result, triggerRow, turnNumber } = ctx;
  const { deliberateSurfaceTurn, interAgentTurn } = sc;
  const { persistedContent } = sc;
  const mayLookAgain = ctx.turnCtx.kind === 'user' && ctx.counterparty.kind === 'user'
    && !ctx.isEngineTurn && !interAgentTurn && !ctx.turnCtx.servedJob && !onLiveCall(ctx.latestUserSource, ctx.inboundChannel)
    && !state.owedInterruptGrant?.afterReply && mayHold(state.steerQueue, 'one-more-look');
  // A field a page or an app took back is a fact, told before any judgment of the reply is asked for; the record is corrected with no reply too.
  const gone = result.toolCalls.length === 0 ? await tookBack(agentId) : '';
  if (gone && persistedContent && !isBareNoReplySentinel(persistedContent) && !interAgentTurn) {
    const held = holdAndSteer(state, { agentId, messageId: ctx.messageId, turnNumber, sc, db }, {
      floor: 'surface-changed', text: persistedContent, unsent: !onLiveCall(ctx.latestUserSource, ctx.inboundChannel),
      steer: fenceMarkedSpan(gone.trim(), 'document', 'the page or window you set it in') + '\n[Engine: if your reply is right as it is, write it again and it is sent.]' });
    if (held) return held;
  }
  if (mayExamine(state.steerQueue)) await askReplyClaims(state, ctx, persistedContent, mayLookAgain);
  // Shared prologue: a terminal reply on a non-inter-agent turn. Every fact the guards find goes back in one hold; the
  // second look is asked only of a reply with no wrong fact.
  if (persistedContent && !isBareNoReplySentinel(persistedContent) && result.toolCalls.length === 0 && !interAgentTurn) {
    const reply = persistedContent;
    // A live call has already heard the reply a check holds.
    const live = onLiveCall(ctx.latestUserSource, ctx.inboundChannel);
    // Asked here under no key of its own: the one keyed guard asks again with its key.
    const found: Array<TruthGuardVerdict & { floor: SteerFloorId }> = [];
    for (const { floor, gate, decide } of TRUTH_GUARDS) {
      if ((floor === 'one-more-look' && found.length > 0) || !mayHold(state.steerQueue, floor, '') || gate?.(state, ctx, reply) === false) continue;
      const verdict = decide(state, ctx, reply);
      if (verdict) found.push({ floor, ...verdict });
    }
    if (found.length > 0) {
      // Held like any reply check: its streamed bubble becomes a working note, and the agent corrects it or does the thing.
      const [{ floor, key }, ...rest] = found;
      const held = holdAndSteer(state, { agentId, messageId: ctx.messageId, turnNumber, sc, db }, {
        floor, text: reply, steer: found.map((f) => f.content).join('\n'), key, also: rest.map((f) => f.floor), unsent: !live, standsFor: floor === 'one-more-look' ? ctx.turnCtx : undefined });
      if (held) return held;
    }
  }

  // Cross-turn respond-once: hold a reply near-identical to one of the last few sent. Never on a turn
  // a human or a deliberate engine surface drives, where a repeat is legitimate.
  if (persistedContent && persistedContent.trim().length > 0 && !triggerRow && !deliberateSurfaceTurn) {
    try {
      const recentReplies = db
        .prepare(
          "SELECT content FROM messages WHERE agent_id = ? AND role = 'assistant' AND content NOT LIKE '[{%' ORDER BY rowid DESC LIMIT 5",
        )
        .all(agentId) as Array<{ content: string }>;
      const match = recentReplies.find(r => isNearDuplicateText(r.content, persistedContent!));
      if (match) {
        // The agent is told which sent reply this matches and decides; written again, it goes out.
        const prev = match.content.replace(/\s+/g, ' ').trim();
        const held = holdAndSteer(state, { agentId, messageId: ctx.messageId, turnNumber, sc, db: ctx.db }, {
          floor: 'near-duplicate-reply', text: persistedContent,
          steer: `[Engine record: your reply matches one you already sent: "${prev.length > 120 ? `${prev.slice(0, 120)}…` : prev}". `
            + 'It has not been sent; written as your final reply again, it is sent again. A final reply of [no-reply] sends nothing.]',
        });
        if (held) {
          logger.info('v2: held a cross-turn near-duplicate reply and told the agent', { turnNumber }, agentId);
          return held;
        }
      }
    } catch {
      // best-effort; never block a reply on a dedup read failure
    }
  }

  // Long text reply: an answer to a text message longer than one long text is held once and pointed to a
  // file. Unlike the near-duplicate hold it runs on human-driven turns too: that is when a text gets a reply.
  const addr = ctx.turnCtx.address;
  if (
    persistedContent && !isBareNoReplySentinel(persistedContent) && result.toolCalls.length === 0
    && addr?.routed && (addr.deliveryChannel === 'imessage' || addr.deliveryChannel === 'sms')
    && persistedContent.length > SMS_PART_CHARS
  ) {
    const held = holdAndSteer(state, { agentId, messageId: ctx.messageId, turnNumber, sc, db: ctx.db }, {
      floor: 'long-text-reply', text: persistedContent, unsent: true,
      steer: `[Engine: not sent yet] This reply is ${persistedContent.length} characters, long for a text message. `
        + 'A long answer belongs in a file: write the full answer with file_write, then reply in a few lines and '
        + fileHandoverWords(addr)
        + 'Write the same reply again and it is sent as it is.',
    });
    if (held) {
      logger.info('v2: held a long text reply and told the agent to put it in a file', { turnNumber }, agentId);
      return held;
    }
  }

  // Inline choice question: a written reply that asks the person to choose with the options run together
  // in one sentence is held once and told the rule. A spoken turn says its options aloud, so it is never held.
  if (
    persistedContent && !isBareNoReplySentinel(persistedContent) && result.toolCalls.length === 0
    && ctx.counterparty.kind === 'user' && !interAgentTurn
    && !onLiveCall(ctx.latestUserSource, ctx.inboundChannel)
    && offeredChoices(persistedContent) === null
  ) {
    const sentence = inlineChoiceQuestion(persistedContent);
    if (sentence) {
      const held = holdAndSteer(state, { agentId, messageId: ctx.messageId, turnNumber, sc, db: ctx.db }, {
        floor: 'inline-choices', text: persistedContent, unsent: true,
        steer: `[Engine: not sent yet] Your reply asks the person to choose and runs the options together in one sentence: `
          + `"${sentence.length > 120 ? `${sentence.slice(0, 120)}…` : sentence}". The rule: ${CHOICES_RULE}. `
          + 'Write the reply again in that form; written again as it is, it is sent as it is.',
      });
      if (held) {
        logger.info('v2: held an inline choice question and told the agent the rule', { turnNumber }, agentId);
        return held;
      }
    }
  }

  sc.persistedContent = persistedContent;
  return proceed(state);
}
