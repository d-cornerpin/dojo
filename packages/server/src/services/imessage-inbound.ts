// The single per-message inbound processor the poll loop calls for one incoming text.
// Order: command intercept, else persist the text and report whether it wakes the agent (the poll sends the one wake).
// handleIMCommand owns the owner gate: a non-owner's command text returns null and flows as chat; a real command is
// answered and the agent NOT woken. `advanceRowId` (poll loop only) commits atomically with the INSERT.

import { getDb } from '../db/connection.js';
import { setConfigValue } from '../config/config-value.js';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { getPrimaryAgentId } from '../config/platform.js';
import { resolveOrCreateConversation } from '../memory/conversations.js';
import { handleIMCommand } from './imessage-commands.js';
import { tellAgentWhatDojoSent } from '../agent/dojo-voice.js';
import { v4 as uuidv4 } from 'uuid';
import { recordInboundMeta } from '../agent/v2/inbound-channel.js';
import { insertMessageIfAbsent, sweepById, type NewMessage } from '../memory/message-store.js';
import { replaceAskTitleFromModel } from '../work/ask-title.js';
import { isContentFreeCourtesy } from '../agent/v2/classifiers/inbound-courtesy.js';
import { inboundIMessageText, strangerTextNotice } from '../tools/inbound-fences.js';
import { findSafeSenderByAddress, recipientKind } from './safe-senders.js';
import { loopHold } from './channel-safe-senders.js';
import { formatBytes } from '../agent/image-prep.js';
import type { ImessageAttachmentResult } from './imessage-attachments.js';
import { sendIMessageText, toldOutcome, getSafeSenders } from './imessage-bridge.js';

const logger = createLogger('imessage');

export interface InboundIMessageInput {
  sender: string;
  cleanedText: string;
  attachmentResult?: ImessageAttachmentResult;
  advanceRowId: number | null;
  wakeAgent: boolean;
  // The chat.db guid, stored as external_message_id; its unique index is the durable dedup.
  externalMessageId?: string | null;
  /** Real send time (ISO) of a stale reconnect replay: ingested as a note, no command, wake or auto-reply. */
  staleSentAtIso?: string | null;
  /** When the sender sent it (ms since 1970), if known: the command intercept does not run a command older than 15 minutes. */
  sentAtMs?: number | null;
}

export type InboundIMessageOutcome =
  | { outcome: 'command'; reply: string; messageId: null }
  | { outcome: 'dispatched'; reply: null; messageId: string; wakes: boolean; conversationId: string | null; busyText: string | null };

export async function processInboundIMessage(
  input: InboundIMessageInput,
): Promise<InboundIMessageOutcome> {
  const { sender, cleanedText, advanceRowId, wakeAgent, externalMessageId } = input;
  const attachmentResult: ImessageAttachmentResult =
    input.attachmentResult ?? { uploadedFiles: [], inlinedTextBlocks: [], mentionedAttachments: [] };
  const primaryId = getPrimaryAgentId();
  const safeSenders = getSafeSenders();

  const totalAttachmentCount =
    attachmentResult.uploadedFiles.length +
    attachmentResult.inlinedTextBlocks.length +
    attachmentResult.mentionedAttachments.length;

  // Command intercept on the text portion only: the reply goes to the SENDER and the agent stays asleep. Stale
  // replays skip it (a days-old "status" must not be answered on reconnect).
  if (cleanedText && !input.staleSentAtIso) {
    const commandResponse = await handleIMCommand(cleanedText, sender, input.sentAtMs);
    if (commandResponse) {
      const sent = toldOutcome(await sendIMessageText(sender, commandResponse));
      tellAgentWhatDojoSent({ agentId: primaryId, recipient: sender, text: commandResponse, why: 'in reply to the text command they sent', sent });
      return { outcome: 'command', reply: commandResponse, messageId: null };
    }
  }

  const db = getDb();
  const msgId = uuidv4();

  // The forwarded body: the caption, inlined text files, and a footer listing attachments not delivered as bytes.
  const bodyParts: string[] = [];
  if (cleanedText) {
    bodyParts.push(cleanedText);
  } else if (totalAttachmentCount > 0) {
    bodyParts.push(totalAttachmentCount === 1
      ? '(attached without a caption)'
      : `(${totalAttachmentCount} files attached without a caption)`);
  }

  if (attachmentResult.inlinedTextBlocks.length > 0) {
    bodyParts.push(attachmentResult.inlinedTextBlocks.join('\n\n'));
  }

  // Audio / video need an inline pointer to the fileId so the agent can call transcribe_audio.
  const audioOrVideoUploads = attachmentResult.uploadedFiles.filter(
    (f) => f.category === 'audio' || f.category === 'video',
  );
  if (audioOrVideoUploads.length > 0) {
    const lines = audioOrVideoUploads.map((f) => {
      const label = f.category === 'audio' ? 'Audio' : 'Video';
      return (
        `[${label} attached: ${f.filename} (${f.size} bytes), fileId: ${f.fileId}]\n` +
        `To transcribe what was said, call transcribe_audio with attachment_id="${f.fileId}".`
      );
    });
    bodyParts.push(lines.join('\n\n'));
  }

  const senderRecord = findSafeSenderByAddress(safeSenders, sender);
  const mentionLines = attachmentResult.mentionedAttachments.map(m =>
    `  • ${m.name} (${m.mimeType}, ${formatBytes(m.size)}): ${m.reason}`,
  );
  // A stranger's file names are theirs, so they stay inside the fence with the rest of their text.
  if (mentionLines.length > 0) {
    bodyParts.push(senderRecord
      ? `[Other attachments this model can't directly process; let the sender know if the format isn't supported]:\n${mentionLines.join('\n')}`
      : `Attachments:\n${mentionLines.join('\n')}`);
  }

  const textForModel = bodyParts.join('\n\n');

  // Sender identity and sharing policy in the framing: who sent it, who they are to the household, the reply recipient.
  // Avoid "user@example.com (user@example.com)" when the display name is just the address.
  const senderLabel = senderRecord
    ? (senderRecord.name && senderRecord.name !== senderRecord.address
        ? `${senderRecord.name} (${senderRecord.address})`
        : senderRecord.address) +
      (senderRecord.description ? ` - ${senderRecord.description}` : '')
    : sender;
  const replyHint = senderRecord ? `To reply, call imessage_send with recipient="${senderRecord.address}", or just write your reply and the engine delivers it. Do NOT pass any other safe-sender's address - that would send to the wrong person.` : '';
  const primary = safeSenders.find(s => s.is_primary);
  const primaryName = primary?.name?.trim() || 'the primary user';
  const ownerSenderName = senderRecord?.name?.trim() || primaryName;
  const updateDiscipline = senderRecord?.is_primary
    ? `This is ${ownerSenderName}, your primary user, texting you directly via iMessage. Reply here; no separate update or permission is needed.`
    : '';
  // No delivery header: the engine auto-routes the model's terminal text back via iMessage (reply-destination.ts).
  // The SOURCE tag below carries policy and sender identity.
  const theirText = inboundIMessageText(senderRecord?.is_primary === true, senderLabel, textForModel);
  const held = senderRecord && !senderRecord.is_primary ? loopHold(sender, senderRecord.name ?? sender, theirText) : null;
  let msgContent = senderRecord
    ? [`[SOURCE: IMESSAGE FROM ${senderLabel} - this person texted YOUR OWN iMessage account (the DOJO bridge - YOUR phone, not the user's). The text arrived via iMessage, not the dashboard chat.`, held ? '' : replyHint, updateDiscipline].filter(Boolean).join(' ') + `] ${theirText}`
    : strangerTextNotice(`[SOURCE: IMESSAGE FROM ${sender}]`, primaryName, sender, textForModel);
  if (input.staleSentAtIso) {
    // The row keeps its real send time in-band (absolute, cache-safe) so the model reads it as history, not a fresh ask.
    msgContent = `[Delivered late: sent ${input.staleSentAtIso}, ingested when this Mac reconnected. Old context, not a fresh message; it was NOT answered at the time.] ${msgContent}`;
  }
  if (held) msgContent = `${held} ${msgContent}`;

  // Structured inbound meta, so the origin projection can tell the owner from a friend (is_primary).
  const inboundMetaObj = {
    channel: 'imessage' as const,
    accountKind: 'agent' as const,
    // Authorize ONLY when a safe-sender record exists, as email, SMS and Teams do: an unknown sender is downgraded
    // to a dashboard notice, never an auto-reply. Owner and known contacts both have a record.
    authorized: !!senderRecord && !held,
    sender,
    recipientAddress: sender,
    chatType: 'dm' as const,
    relation: (senderRecord?.is_primary
      ? 'owner'
      : senderRecord
        ? 'known_contact'
        : 'third_party') as 'owner' | 'known_contact' | 'third_party',
    // Structured agent-ness of the sender, so downstream gates (ack suppression, courtesy damping) branch on data.
    senderIsAgent: !!senderRecord?.is_agent,
  };

  // Atomic persist: INSERT + inbound_meta (+ the poll loop cursor advance, when a ROWID is supplied) commit in ONE
  // transaction, so the cursor is never past an unpersisted row. Conversation identity is resolved BEFORE it.
  const conversationId = resolveOrCreateConversation(primaryId, {
    channel: 'imessage', provider: 'imessage', counterpartyId: sender,
    counterpartyName: senderRecord?.name ?? null, threadRoot: null,
  });
  // The routing facts already decided (inboundMetaObj) are stamped IN the insert so the row is never briefly
  // unstamped. insertMessageIfAbsent keeps the external_message_id dedup (ON CONFLICT DO NOTHING).
  const inboundRow: NewMessage = {
    id: msgId,
    agentId: primaryId,
    role: 'user',
    content: msgContent,
    attachments: attachmentResult.uploadedFiles.length > 0 ? JSON.stringify(attachmentResult.uploadedFiles) : null,
    conversationId,
    externalMessageId: externalMessageId ?? null,
    channel: inboundMetaObj.channel,
    senderId: inboundMetaObj.sender,
    authorized: inboundMetaObj.authorized,
  };
  let persisted: ReturnType<typeof insertMessageIfAbsent> = null;
  db.transaction(() => {
    // `conversationId` stays spelled in the write itself: identity is stamped ATOMICALLY with the row, and the
    // serve-boundary conformance walk reads exactly this statement.
    persisted = insertMessageIfAbsent({ ...inboundRow, conversationId });
    if (persisted !== null) {
      recordInboundMeta(msgId, inboundMetaObj);
      if (input.staleSentAtIso) {
        // A stale reconnect replay is a NOTE: claimable as context but swept from the waiting set (no late auto-reply).
        sweepById(msgId);
      }
    }
    if (advanceRowId !== null) {
      // The cursor moves even when the insert was the designed no-op: an old text re-inserted under a fresh ROWID
      // (the guid ring forgot it, the unique index did not) must still be passed, or the poll re-reads it forever.
      setConfigValue('imessage_last_rowid', String(advanceRowId));
    }
  })();

  if (persisted === null) {
    // This guid is already stored: a broadcast for an unstored id would render a bubble that vanishes on reload.
    logger.info('Inbound iMessage already stored (same guid), not shown or woken again', { rowid: advanceRowId });
    return { outcome: 'dispatched', reply: null, messageId: msgId, wakes: false, conversationId, busyText: null };
  }

  // Everything below is POST-COMMIT: the row is durable and (poll loop) the cursor advanced, so a failure here
  // must never look like a persist failure to the caller (no retry or rollback).

  // The ask was filed with its own identifier inside the transaction above; the system model now writes the real
  // title over it, started here (fire-and-forget) since this bridge owns its outer transaction.
  void replaceAskTitleFromModel(inboundRow, msgId);

  // Whether this row needs the agent woken; the poll reads it to wake once after its whole pass.
  let wakes = false;
  // The text owed a busy line, once the poll has read its whole pass: only a person's wake-worthy row earns one.
  let busyText: string | null = null;
  try {
    broadcast({
      type: 'chat:message',
      agentId: primaryId,
      message: {
        id: msgId,
        agentId: primaryId,
        role: 'user' as const,
        content: msgContent,
        // Carry the SAME inbound_meta and conversationId as the DB row, so the origin stamp derives identical
        // attribution live and on refetch.
        conversationId,
        inboundMeta: JSON.stringify(inboundMetaObj),
        tokenCount: null,
        modelId: null,
        cost: null,
        latencyMs: null,
        createdAt: new Date().toISOString(),
        // Attachments ride the WS payload so the dashboard renders thumbnails the moment the iMessage arrives.
        ...(attachmentResult.uploadedFiles.length > 0
          ? { attachments: attachmentResult.uploadedFiles }
          : {}),
      },
    });

    // Courtesy damping: a KNOWN AGENT sender volleying content-free courtesy (a stock sign-off, or one of our own
    // ack-pool lines) must not wake a full turn. The row is already persisted; dispatch is skipped and a system
    // marker keeps history legible. Human senders and agent messages with real content fall through.
    const dampCourtesy =
      wakeAgent &&
      !!senderRecord?.is_agent &&
      !!cleanedText &&
      isContentFreeCourtesy(cleanedText);

    if (dampCourtesy && senderRecord) {
      const markerId = uuidv4();
      const markerContent = `[Courtesy reply from ${senderRecord.name} received; no turn taken]`;
      try {
        // The marker row and its frame both carry the conversationId, so live and reload agree.
        insertMessageIfAbsent({
          id: markerId, agentId: primaryId, role: 'system', content: markerContent, conversationId,
        });
        broadcast({
          type: 'chat:message',
          agentId: primaryId,
          message: {
            id: markerId, agentId: primaryId, role: 'system' as const,
            content: markerContent,
            conversationId,
            tokenCount: null, modelId: null, cost: null, latencyMs: null,
            createdAt: new Date().toISOString(),
          },
        });
      } catch (markerErr) {
        logger.warn('Failed to persist courtesy-damping marker (non-fatal)', {
          error: markerErr instanceof Error ? markerErr.message : String(markerErr),
        });
      }
      logger.info('damped content-free courtesy from agent sender (no turn taken)', {
        from: recipientKind(sender), name: senderRecord.name,
      });
    } else if (wakeAgent && senderRecord && !held) {
      wakes = true;
      if (!senderRecord.is_agent) busyText = cleanedText;
    }
  } catch (postErr) {
    logger.error('Post-persist broadcast/dispatch failed for inbound iMessage (row is persisted; re-drain will serve it)', {
      rowid: advanceRowId,
      error: postErr instanceof Error ? postErr.message : String(postErr),
    });
  }

  return { outcome: 'dispatched', reply: null, messageId: msgId, wakes, conversationId, busyText };
}
