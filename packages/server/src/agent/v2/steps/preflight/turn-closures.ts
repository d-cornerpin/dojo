// The turn's closures handed to later steps: the stranded-ask re-arm, the routing pill, the answer-key
// setter and the engine ack. Functions, not values, because they read the bag live.

import { v4 as uuidv4 } from 'uuid';
import { stripMoodMarker, withRoutingState, type DisplayKind } from '@dojo/shared';
import { broadcast } from '../../../../gateway/ws.js';
import { createLogger } from '../../../../logger.js';
import { insertMessageIfAbsent, START_ACK_ORIGIN_INTENT } from '../../../../memory/message-store.js';
import { resolveRecipientDisplay } from '../../../../contacts/resolve-recipient.js';
import type { TurnContext } from '../../../turn-context.js';
import { engineAckReachesTheirChannel, type TurnCounterparty } from '../../counterparty.js';
import { recordHeld, withOutboundAsync } from '../../outbound.js';
import { replyAddressFor, writeRoutingPill } from '../../channel-sender.js';
import { queueReply } from '../../deliveries.js';
import { engineMayRouteTo } from '../../../access/engine-route.js';
import type { PreflightContext, PreflightScratch } from './index.js';

const logger = createLogger('v2-loop');

export interface TurnClosuresInputs {
  readonly counterparty: TurnCounterparty;
  readonly turnNumber: number;
  readonly revertTriggerStampOnAbort: () => void;
}

export interface TurnClosuresOutputs {
  readonly reArmIfStrandedNoAnswer: () => void;
  readonly persistRoutingMarker: (label: string) => void;
  readonly noteTerminalAnswer: (rowId: string, surface: string) => void;
  readonly deliverEngineUserAck: (
    text: string, originIntent?: string | null, reuseId?: string | null, displayKind?: DisplayKind | null,
  ) => Promise<void>;
}

export function runTurnClosures(
  turnCtx: TurnContext,
  ctx: PreflightContext,
  sc: PreflightScratch,
  input: TurnClosuresInputs,
): TurnClosuresOutputs {
  const { agentId } = ctx;
  const { counterparty, turnNumber, revertTriggerStampOnAbort } = input;
  // On a clean retry (no text, no surfaced reply, no send, no non-idempotent call) puts a claimed engine
  // event back to be served again at finalize. A person's message is not served again by itself.
  const reArmIfStrandedNoAnswer = () => {
    if (
      !turnCtx.state!.lastAssistantTextForIM &&
      !turnCtx.state!.surfacedReplyThisTurn &&
      !Object.values(turnCtx.state!.explicitSendThisTurn).some(Boolean) &&
      turnCtx.state!.nonIdempotentCallsThisTurn === 0
    ) {
      revertTriggerStampOnAbort();
    }
  };

  // The dashboard's routing pill for this turn; the deliveries row is written by the send's own door.
  const persistRoutingMarker = (label: string): void => { writeRoutingPill(agentId, turnNumber, label); };

  /** The one setter of the truthful-answer key; that key alone decides whether the turn answered. */
  const noteTerminalAnswer = (rowId: string, surface: string): void => {
    sc.terminalAnswerRowId = rowId;
    logger.debug('v2: truthful-answer key set', { agentId, rowId, surface }, agentId);
  };

  const deliverEngineUserAck = async (
    text: string, originIntent: string | null = null, reuseId: string | null = null,
    displayKind: DisplayKind | null = null,
  ): Promise<void> => {
    // Delivers a model-written line early as an assistant row and pushes it to the counterparty's channel.
    // `reuseId` makes an already-streamed bubble the delivered row; `displayKind` overrides the classifier
    // (null means classify). `originIntent` marks a start-ack structurally; null keeps a substantive reply.
    // origin_kind stays NULL so `deriveOrigin` still reads the row as the agent speaking.
    const ackId = reuseId ?? uuidv4();
    try {
      insertMessageIfAbsent({
        id: ackId, agentId, role: 'assistant', content: text, turnNumber, originIntent,
        ...(displayKind ? { displayKind } : {}),
      });
      broadcast({
        type: 'chat:message',
        agentId,
        message: {
          id: ackId, agentId, role: 'assistant' as const,
          content: text,
          tokenCount: null, modelId: null, cost: null, latencyMs: null,
          createdAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      logger.warn('v2: engine user-ack persist/broadcast failed (non-fatal)', {
        agentId, error: err instanceof Error ? err.message : String(err),
      }, agentId);
    }
    // Queue the line for the person's text channel (a phone call hears it at once), best effort: it stands in chat
    // regardless. A start line is never an answer.
    try {
      if (counterparty.kind !== 'user') return;
      // One channel guard for every arm: a withheld line costs the channel hop, never the line.
      if (!engineMayRouteTo(agentId, counterparty.channel)) {
        logger.warn('v2: engine user-ack channel push withheld (the sending agent holds no grant on this channel; the ack stands in chat)', {
          agentId, channel: counterparty.channel,
        }, agentId);
        return;
      }
      const inbound = turnCtx.state!.inboundContext;
      const startLine = originIntent === START_ACK_ORIGIN_INTENT;
      if (counterparty.channel === 'phone' && inbound?.phoneCallSid) {
        const { getCallSession } = await import('../../../../twilio/call-session.js');
        const session = getCallSession(inbound.phoneCallSid);
        let heard = false;
        if (session && !session.isEnded()) {
          const generation = session.getSpeechGeneration();
          // This line already went to the call as the model wrote it when the turn is a streamed one: it
          // was heard when a handed-over part was; a continued job's line is spoken here, and its row keeps
          // the words so the turn's end says only what follows them.
          heard = turnCtx.phoneStreamCallSid
            ? (await Promise.all([...turnCtx.phoneStreamSaid])).some(Boolean)
            : await withOutboundAsync(
              {
                agentId, tool: startLine ? 'engine-ack' : 'auto-route', channel: 'phone', text,
                recipientId: inbound.phoneFromNumber ?? counterparty.senderId ?? null,
                conversationId: turnCtx.root?.conversationId ?? null,
              },
              () => session.queueAgentSay(text),
            );
          // Only the caller speaking moves the generation.
          if (!heard && session.getSpeechGeneration() !== generation) turnCtx.phoneHushedAnswer = stripMoodMarker(text);
          const label = `phone call to ${resolveRecipientDisplay('phone', inbound.phoneFromNumber ?? counterparty.senderId ?? '(unknown)')}`;
          persistRoutingMarker(heard ? label : withRoutingState(label, 'not delivered', 'the caller did not hear it'));
        }
        // A start line nobody heard is on the ledger as held, so no turn of this request counts it as said.
        if (startLine && !heard) recordHeld({ agentId, tool: 'engine-ack', channel: 'phone', conversationId: turnCtx.root?.conversationId ?? null }, 'the caller did not hear it');
        return;
      }
      if (!engineAckReachesTheirChannel(counterparty) || !counterparty.senderId) return;
      const address = replyAddressFor({ ...inbound, channel: counterparty.channel, sender: counterparty.senderId });
      if (!address) return;
      await queueReply({ agentId, turnNumber, root: turnCtx.root ?? null, text: stripMoodMarker(text), address, kind: startLine ? 'start-line' : 'reply' });
    } catch (err) {
      logger.warn('v2: engine user-ack channel delivery failed (non-fatal)', {
        agentId, error: err instanceof Error ? err.message : String(err),
      }, agentId);
    }
  };

  return {
    reArmIfStrandedNoAnswer, persistRoutingMarker, noteTerminalAnswer,
    deliverEngineUserAck,
  };
}
