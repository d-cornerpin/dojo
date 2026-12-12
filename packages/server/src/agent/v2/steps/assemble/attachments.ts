// The assemble step's tail append: the person's own attachments, past the volatile boundary.

import type { AssembledContext } from '../../../../memory/assembler.js';
import { insertMessageIfAbsent } from '../../../../memory/message-store.js';
import { broadcast } from '../../../../gateway/ws.js';
import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '../../../../logger.js';
import { attachmentsWithinRoom } from '../../../../memory/kept-row-view.js';

const logger = createLogger('v2-loop');

export interface AttachmentsInput {
  readonly agentId: string;
  readonly turnNumber: number;
  readonly messages: AssembledContext['messages'];
  /** The assembly's content room (`allocation.budgetTokens`); an attachment over it alone gets its note. */
  readonly roomTokens?: number;
}

export async function injectAttachments(input: AttachmentsInput): Promise<void> {
  const { agentId, turnNumber, messages } = input;

  // Each FRESH image resize gets a one-shot system note; later turns hit the on-disk cache and stay silent.
  const { injectAttachmentBlocks } = await import('../../../runtime.js');
  const freshResizes = injectAttachmentBlocks(messages, agentId) ?? [];   // `??`: older mocks return undefined
  attachmentsWithinRoom(messages, input.roomTokens);   // never forced in whole over the room
  if (freshResizes.length > 0) {
    try {
      const { formatBytes } = await import('../../../image-prep.js');
      const lines = freshResizes.map((r) => {
        if (r.note) return r.note;
        const orig = r.originalSize ?? 0;
        const fin = r.finalSize ?? 0;
        return `Image \`${r.filename}\` was downscaled from ${formatBytes(orig)} to ${formatBytes(fin)} to fit the model's 5 MB per-image limit.`;
      });
      const noteContent = `[Engine: input preparation]\n${lines.join('\n')}`;
      const noteId = uuidv4();
      insertMessageIfAbsent({ id: noteId, agentId, role: 'system', content: noteContent, turnNumber });
      broadcast({
        type: 'chat:message',
        agentId,
        message: {
          id: noteId, agentId, role: 'system' as const,
          content: noteContent,
          tokenCount: null, modelId: null, cost: null, latencyMs: null,
          createdAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      logger.warn('v2: failed to persist image-resize system note (non-fatal)', {
        agentId, error: err instanceof Error ? err.message : String(err),
      }, agentId);
    }
  }
}
