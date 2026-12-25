
import type { Message } from '@dojo/shared';
import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '../../../../logger.js';
import { broadcast } from '../../../../gateway/ws.js';
import { insertMessageIfAbsent } from '../../../../memory/message-store.js';
import { dojoVoice, tellAgentFilesPostedByDojo } from '../../../dojo-voice.js';
import { getDb } from '../../../../db/connection.js';
import { afterCommit, withUnit } from '../../../../db/unit.js';
import type { QueuedFiles } from '../../../pending-attachments.js';
import { turnParkedTheJob } from '../../engine-exit.js';
import type { TeardownContext } from './index.js';

const logger = createLogger('v2-loop');

/** Posts files as a dashboard-only message in the conversation they were made for; no iMessage/voice re-push, since the
 *  channel context may be half-resolved and a send is not idempotent. */
function postFiles(agentId: string, files: QueuedFiles, conversationId: string | null): void {
  const { attachments, captions, turnNumber } = files;
  if (attachments.length === 0) return;
  const engineCaption = captions.length === 0;   // no caption from the agent: the Dojo speaks, labelled
  const caption = engineCaption
    ? dojoVoice('the agent prepared these files, but its turn ended early.')
    : captions.join('\n\n');
  const id = uuidv4();
  const posted = insertMessageIfAbsent({
    id, agentId, role: 'assistant', content: caption,
    attachments: JSON.stringify(attachments), conversationId, turnNumber,
  });
  afterCommit(() => {
    broadcast({
      type: 'chat:message',
      agentId,
      message: {
        id, agentId, role: 'assistant' as Message['role'],
        content: caption,
        tokenCount: null, modelId: null, cost: null, latencyMs: null,
        createdAt: new Date().toISOString(),
        attachments,
      },
    });
    if (posted && engineCaption) tellAgentFilesPostedByDojo(agentId, attachments, caption);   // told only once the row exists
    logger.warn('v2: flushed stranded show_to_user attachments in turn teardown', {
      agentId, fileCount: attachments.length, turnNumber,
    }, agentId);
  });
}

/** Runs on every exit path: a throw skips the in-turn drains, and queued show_to_user files must not ride a later,
 *  unrelated reply. A park is not the job's end: its files wait for the turn that carries the job on. Files of an
 *  earlier turn that no reply can take any more (its process died, its job ended elsewhere) are shown here too. */
export async function flushStrandedAttachments(ctx: TeardownContext): Promise<void> {
  const { agentId, turnNumber, chosenConversationId, counterparty } = ctx;
  try {
    const { drainAbandonedAttachments, drainPendingAttachmentsWithCaptions } = await import('../../../pending-attachments.js');
    // One unit each: files count as delivered only once the message that carries them is written.
    if (!turnParkedTheJob(agentId)) withUnit(() => {
      const own = drainPendingAttachmentsWithCaptions(agentId);
      if (counterparty.kind !== 'agent') postFiles(agentId, { ...own, turnNumber }, chosenConversationId);
    });
    withUnit(() => {
      for (const files of drainAbandonedAttachments(agentId)) {
        const turn = getDb().prepare(`SELECT t.kind AS kind, m.conversation_id AS conversationId FROM turns t LEFT JOIN messages m ON m.id = t.source_message_id
          WHERE t.agent_id = ? AND t.turn_number = ?`).get(agentId, files.turnNumber) as { kind: string | null; conversationId: string | null } | undefined;
        if (turn?.kind !== 'a2a') postFiles(agentId, files, turn?.conversationId ?? null);
      }
    });
  } catch (err) {
    logger.warn('v2: teardown attachment flush failed (non-fatal)', {
      agentId, error: err instanceof Error ? err.message : String(err),
    }, agentId);
  }
}
