// Reply-destination resolver: decides WHERE the terminal reply goes, then queues it for the channel sender,
// speaks it on a live call, or records why it was held. Exactly one of those happens.
// The dev test kit's instrument manifest anchors on the entry guard line below; keep its text unchanged.

import { createLogger } from '../../../../logger.js';
import { isPrimaryAgent } from '../../../../config/platform.js';
import { redactHandedCredentials } from '../../../../credentials/secret-fields.js';
import { withRoutingState } from '@dojo/shared';
import { resolveRecipientDisplay } from '../../../../contacts/resolve-recipient.js';
import { outboundRoot, describeOutboundRoot } from '../../outbound-root.js';
import { answersAContact, isTextChannel, resolveDeliveryChannel } from '../../turn-address.js';
import { steerFired } from '../../steer-queue.js';
import { withOutboundAsync, recordHeld, recordedId } from '../../outbound.js';
import { queueReply, wordsSentTo, wordsNotYetSent, promoteStartLineToAnswer } from '../../deliveries.js';
import { replyAddressFor } from '../../channel-sender.js';
import { engineMayRouteTo, engineRouteRefusalReason } from '../../../access/engine-route.js';
import type { ReplyDestination } from '../../reply-destination.js';
import { advance, type AgentTurnState } from '../../state.js';
import { appendUndeliveredLinks } from './link-backstop.js';
import type { FinalizeContext } from './index.js';
import { postAgentNotice } from '../../../agent-notice.js';
import { workGoesOn } from '../../../turn-context.js';

const logger = createLogger('v2-loop');

/** Returns the state it advanced. The words the person already has from this turn are read from the deliveries
 *  ledger, so only what the reply adds to them is queued. */
export async function routeTerminalReply(
  state: AgentTurnState,
  ctx: FinalizeContext,
): Promise<AgentTurnState> {
  const { agentId, turnNumber, turnCtx, counterparty, chosenConvKey, settledContextWakeTurn, isEngineTurn } = ctx;

  // Chips (a canvas document, the live screen) stay on the dashboard; real files ride a reply to the owner.
  const files = answersAContact(counterparty) ? [] : turnCtx.replyFiles.filter((f) => !f.openInCanvas && !f.screenShare).map((f) => f.path);
  // Route the reply back to the inbound channel, else the dashboard.
  if (isPrimaryAgent(agentId) && (state.lastAssistantTextForIM || files.length > 0)) {
    try {
      const { isImessageConfigured } = await import('../../../../services/presence.js');
      // The bound inbound comes from the turn's address, since a continuation has no trigger row.
      const boundInbound = turnCtx.address ? turnCtx.address.boundChannel : state.inboundChannel;
      // One source for the rule: the resolver that told the agent where its reply goes. An agent
      // counterparty never auto-routes to a person; without an address the counterparty says so.
      const routeAddress = turnCtx.address ?? {
        kind: counterparty.kind === 'agent' ? 'agent' as const : 'person' as const,
        boundChannel: state.inboundChannel, autoRoutes: true,
      };
      const destination = resolveDeliveryChannel(routeAddress);
      // Files go only by iMessage, so a turn with files and no words routes only there, as a reply with no text.
      if (!state.lastAssistantTextForIM && (destination !== 'imessage' || files.length === 0)) return state;
      if (state.lastAssistantTextForIM === null) state = advance(state, { lastAssistantTextForIM: '' });
      const own = state.lastAssistantTextForIM!;
      const sent = wordsSentTo(agentId, turnNumber, turnCtx.root?.conversationId ?? null);
      if (turnCtx.phoneHushedAnswer) sent.push(turnCtx.phoneHushedAnswer);
      // Whether the model's own words are a whole repeat, asked before finalize's links join them.
      const wholeRepeat = own !== '' && wordsNotYetSent(own, sent) === '';
      // Nothing else is queued, so a start line that is those very words is written as the answer itself.
      if (wholeRepeat && !workGoesOn(turnCtx)) promoteStartLineToAnswer(agentId, turnNumber, turnCtx.root?.conversationId ?? null, own);
      // Only a file the reply really carries stands in for its link.
      state = await appendUndeliveredLinks(state, ctx, destination, destination === 'dashboard' || destination === 'imessage' ? files : []);
      // Words the person already has from this turn are not sent or spoken again: only what follows them goes.
      const unsent = wordsNotYetSent(state.lastAssistantTextForIM!, sent);
      // A user-facing CHANNEL PUSH needs an affirmative root (`outbound-root.ts`); with none it is held.
      // Only the push is withheld: the reply stays persisted and visible in the dashboard.
      const routeRoot = outboundRoot({
        inboundChannel: boundInbound,
        settledContextWakeTurn,
        counterpartyKind: counterparty.kind,
        isEngineTurn,
        // A required reply is the agent's own answer to the person waiting; same standing.
        forcedReply: steerFired(state.steerQueue, 'forced-reply'),
      });
      const settledContextHold = routeRoot.held;
      // One line per settled-wake user-facing outbound, with the outcome and the root that permitted it.
      if (settledContextWakeTurn && counterparty.kind !== 'agent') {
        const heldNow = (settledContextHold || !!turnCtx.pushHeld) && destination !== 'dashboard';
        logger.warn('settled-context tripwire: user-facing outbound from a wake turn whose visible conversations were all answered; verify it is a genuine delivery and not a re-answer', {
          agentId, turnNumber, convKey: chosenConvKey ?? null,
          inboundChannel: state.inboundChannel, destination,
          outcome: heldNow ? 'held' : (destination === 'dashboard' ? 'dashboard' : `channel:${destination}`),
          outboundRoot: routeRoot.root, outboundRoots: routeRoot.roots,
          explicitSend: Object.values(state.explicitSendThisTurn).some(Boolean),
          replyChars: (state.lastAssistantTextForIM ?? '').length,
        }, agentId);
      }

      await sendOrHold(state, ctx, { destination, settledContextHold, routeRoot, imessageConfigured: isImessageConfigured(), unsent, wholeRepeat, files });
    } catch (err) {
      logger.warn('reply-destination routing failed', {
        agentId,
        error: err instanceof Error ? err.message : String(err),
      }, agentId);
    }
  }

  return state;
}

/** The line written for held calls goes out now, for the turn goes on (`forced-reply.ts` asks for the calls and the answer); one
 *  about a running command goes at the turn's end, which is near. */
export async function routeLineNow(state: AgentTurnState, ctx: FinalizeContext): Promise<AgentTurnState> {
  const { turnCtx } = ctx, line = state.lastAssistantTextForIM;
  if (!line || turnCtx.commandOut || !workGoesOn(turnCtx)) return state;
  await routeTerminalReply(state, ctx);
  Object.assign(turnCtx, { callsHeldForLine: line, engineStartAckDeliveredThisTurn: true, replyFiles: [] });
  return advance(state, { lastAssistantTextForIM: null });
}

interface RouteDecision {
  readonly destination: ReplyDestination;
  readonly settledContextHold: boolean;
  readonly routeRoot: ReturnType<typeof outboundRoot>;
  readonly imessageConfigured: boolean;
  readonly unsent: string;
  readonly wholeRepeat: boolean;
  readonly files: string[];
}

/** Queues, speaks or holds the terminal reply. It never advances the state. */
async function sendOrHold(state: AgentTurnState, ctx: FinalizeContext, r: RouteDecision): Promise<void> {
  const { agentId, turnNumber, turnCtx, counterparty, persistRoutingMarker } = ctx;
  const { destination, settledContextHold, routeRoot } = r;
  const conversationId = turnCtx.root?.conversationId ?? null;

  if ((settledContextHold || !!turnCtx.pushHeld) && destination !== 'dashboard') {
    // No affirmative root on a settled wake, or the proactive limit: withhold the push, keep the reply in the
    // dashboard and mark the pill "held". The held row carries why, so a hold reads apart from a push.
    recordedId(recordHeld({ agentId, tool: 'auto-route', channel: 'dashboard', conversationId }, turnCtx.pushHeld ?? describeOutboundRoot(routeRoot)),
      'v2: settled-context hold', { agentId, turnNumber });
    persistRoutingMarker(turnCtx.pushHeld ? 'held in dashboard: the proactive limit' : 'held in dashboard: no active conversation');
    logger.warn('settled-context hold: withheld auto-route channel push; reply stays visible in dashboard', {
      agentId, turnNumber, destination,
      outboundRoot: routeRoot.root, pushHeld: turnCtx.pushHeld,
    }, agentId);
    if (turnCtx.pushHeld) tellAgentReplyHeld(agentId, destination, 'the owner has not answered your last messages sent on your own', '');
  } else if (destination !== 'dashboard' && !engineMayRouteTo(agentId, destination)) {
    // One channel-grant door for every arm; the reply stays in the dashboard.
    recordedId(recordHeld({ agentId, tool: 'auto-route', channel: destination, conversationId }, engineRouteRefusalReason(destination)),
      'v2: auto-route withheld (no channel grant)', { agentId, turnNumber, destination });
    persistRoutingMarker('held (no channel grant)');
    logger.warn('auto-route withheld: the sending agent holds no grant on this channel', {
      agentId, turnNumber, destination,
    }, agentId);
    tellAgentReplyHeld(agentId, destination, 'you have no permission to send on that channel');
  } else if (destination === 'phone' && state.inboundContext?.phoneCallSid) {
    if (r.unsent) await speakOnCall(state, ctx, r.unsent);
  } else if (isTextChannel(destination)) {
    if (!r.unsent && (destination !== 'imessage' || r.files.length === 0)) return;
    // An iMessage reply goes to this turn's iMessage counterparty; with none, to the owner.
    const sender = counterparty.kind === 'user' && counterparty.channel === 'imessage' ? counterparty.senderId ?? undefined : undefined;
    const address = destination === 'imessage' && !r.imessageConfigured
      ? null
      : replyAddressFor({ ...state.inboundContext, channel: destination, sender, relation: counterparty.kind === 'user' ? counterparty.relation : undefined });
    const queued = address !== null && await queueReply({ agentId, turnNumber, root: turnCtx.root ?? null, text: r.unsent, address, files: r.files, kind: r.wholeRepeat ? 'download-links' : workGoesOn(turnCtx) ? 'start-line' : 'reply' }) !== null;
    if (!queued) {
      const why = address === null ? `there was no ${destination} address to send it to` : 'it could not be queued';
      recordedId(recordHeld({ agentId, tool: 'auto-route', channel: destination, conversationId }, `${why}; the reply is in the dashboard chat`),
        'v2: auto-route held (not queued)', { agentId, turnNumber, destination });
      tellAgentReplyHeld(agentId, destination, why);
    }
  }
}

const REACH_THEM_ANOTHER_WAY = ' If they need to hear it, reach them another way in your own words.';

/** The agent is told once that its reply stayed in the dashboard: nothing sends a held reply later. */
function tellAgentReplyHeld(agentId: string, destination: ReplyDestination, why: string, after = REACH_THEM_ANOTHER_WAY): void {
  postAgentNotice({
    toAgentId: agentId, fromName: 'Reply delivery', selfIntro: false,
    brief: `Your reply did not go out on the ${destination} channel: ${why}, so it stayed in the dashboard chat and will not be sent later. Do not say it arrived.${after}`,
  });
}

/** Speaks the reply on the active call. Streaming TTS already handed over the body and its last piece as
 *  they ended; here the turn only waits for those parts. Otherwise `unsent`, the words the caller does not
 *  have yet, is queued, so nothing is silently dropped. */
async function speakOnCall(state: AgentTurnState, ctx: FinalizeContext, unsent: string): Promise<void> {
  const { agentId, turnCtx, persistRoutingMarker } = ctx;
  const inbound = state.inboundContext!;
  const replyOut = redactHandedCredentials(agentId, unsent);
  try {
    const label = `phone call to ${resolveRecipientDisplay('phone', inbound.phoneFromNumber ?? '(unknown)')}`;
    const pill = (heard: boolean): string => (heard ? label : withRoutingState(label, 'not delivered', 'the caller did not hear it'));
    const { getCallSession } = await import('../../../../twilio/call-session.js');
    const session = getCallSession(inbound.phoneCallSid!);
    if (!session || session.isEnded()) {
      logger.warn('phone auto-reply skipped: the call has ended', { agentId, callSid: inbound.phoneCallSid }, agentId);
      recordedId(recordHeld({ agentId, tool: 'auto-route', channel: 'phone', conversationId: turnCtx.root?.conversationId ?? null }, 'the call had ended'),
        'v2: phone reply held (call ended)', { agentId });
      tellAgentReplyHeld(agentId, 'phone', 'the call has ended');
    } else if (turnCtx.phoneStreamFlushedAny) {
      // The turn's end waits for the parts it handed over as the answer ran: the reply is heard only when
      // one was queued. One reply is one outbound row, however many parts it is spoken in.
      const heard = (await Promise.all([...turnCtx.phoneStreamSaid])).some(Boolean);
      persistRoutingMarker(pill(heard));
      logger.info('routed reply via phone TTS (streamed)', {
        agentId,
        callSid: inbound.phoneCallSid,
        totalTextLength: replyOut.length,
      }, agentId);
    } else {
      const heard = await withOutboundAsync(
        {
          agentId, tool: workGoesOn(turnCtx) ? 'engine-ack' : 'auto-route', channel: 'phone',
          recipientId: inbound.phoneFromNumber ?? null,
          conversationId: turnCtx.root?.conversationId ?? null,
        },
        () => session.queueAgentSay(replyOut),
      );
      persistRoutingMarker(pill(heard));
      logger.info('routed reply via phone TTS', {
        agentId,
        callSid: inbound.phoneCallSid,
        textLength: replyOut.length,
      }, agentId);
    }
  } catch (err) {
    logger.warn('phone auto-reply crashed', {
      agentId, error: err instanceof Error ? err.message : String(err),
    }, agentId);
  }
}
