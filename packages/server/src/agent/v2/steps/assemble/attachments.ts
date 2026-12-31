// The assemble step's tail append: the person's own attachments, past the volatile boundary.

import fs from 'node:fs';
import type Anthropic from '@anthropic-ai/sdk';
import type { LaneMessage } from '../../../../memory/lanes.js';
import { insertMessageIfAbsent } from '../../../../memory/message-store.js';
import { broadcast } from '../../../../gateway/ws.js';
import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '../../../../logger.js';
import { getDb } from '../../../../db/connection.js';
import { attachmentFenceOf, bracketed, drawnFence, droppedAttachmentNote, type AttachmentFence } from '../../../../tools/inbound-fences.js';
import { rectifyAttachment, type AttachmentInput } from '../../../input-rectification.js';
import { attachmentsWithinRoom, mediaNoteBlocks } from '../../../../memory/kept-row-view.js';
import { pdfBlockTokens, picturesRefused } from '../../../../memory/turn-attachments.js';

const logger = createLogger('v2-loop');

export interface AttachmentsInput {
  readonly agentId: string;
  readonly turnNumber: number | undefined;
  readonly messages: LaneMessage[];
  /** The assembly's content room (`allocation.budgetTokens`); an attachment over it alone gets its note. */
  readonly roomTokens?: number;
}

export async function injectAttachments(input: AttachmentsInput): Promise<void> {
  const { agentId, turnNumber, messages } = input;

  // Each FRESH image resize gets a one-shot system note; later turns hit the on-disk cache and stay silent.
  const freshNotes = await injectAttachmentBlocks(messages, agentId, input.roomTokens);
  attachmentsWithinRoom(messages, input.roomTokens);   // never forced in whole over the room
  if (freshNotes.length > 0) {
    try {
      const noteContent = `[Engine: input preparation]\n${freshNotes.join('\n')}`;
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

/** Adds to each message the pictures and PDFs of the stored rows it names (`attachmentRows`, set by the assembler),
 *  after its own content; returns the fresh rectification notes. */
export async function injectAttachmentBlocks(messages: LaneMessage[], agentId: string, room?: number): Promise<string[]> {
  const freshNotes: string[] = [];
  const rowById = getDb().prepare('SELECT attachments, inbound_meta FROM messages WHERE id = ? AND attachments IS NOT NULL');
  const refused = picturesRefused(agentId);
  for (const msg of messages) {
    const files: Anthropic.ContentBlockParam[] = [];
    for (const id of msg.attachmentRows ?? []) {
      const row = rowById.get(id) as { attachments: string; inbound_meta: string | null } | undefined;
      if (!row) continue;
      const fence = attachmentFenceOf(row.inbound_meta, id);   // a contact's file is fenced (tools/inbound-fences.ts)
      try {
        for (const att of JSON.parse(row.attachments) as AttachmentInput[]) files.push(...await fileBlocks(att, fence, refused, freshNotes, msg.role === 'user' ? room : undefined));
      } catch { /* a row whose list cannot be read adds nothing */ }
    }
    delete msg.attachmentRows;
    if (files.length === 0) continue;
    const own: Anthropic.ContentBlockParam[] = typeof msg.content !== 'string' ? msg.content : msg.content ? [{ type: 'text', text: msg.content }] : [];
    msg.content = [...own, ...files];
  }
  return freshNotes;
}

/** One stored file as the model gets it: the picture or PDF, or a note that says why it is not shown. */
async function fileBlocks(att: AttachmentInput, fence: AttachmentFence | null, refused: boolean, freshNotes: string[], room?: number): Promise<Anthropic.ContentBlockParam[]> {
  if (att.category !== 'image' && att.category !== 'pdf') return [];
  const isImage = att.category === 'image';
  const dropped = (reason: string): Anthropic.ContentBlockParam[] => [droppedAttachmentNote(fence, isImage ? 'image' : 'PDF', att.filename, reason)];
  if (isImage && refused) return dropped('was refused by the model (too large, too many at once, or of a format it does not take)');
  try {
    if (!fs.existsSync(att.path)) return dropped('is missing on disk');
    if (!isImage) {
      if (room !== undefined) {
        const bytes = fs.statSync(att.path).size;
        const tokens = pdfBlockTokens(att.filename, bytes);
        if (tokens > room) return mediaNoteBlocks({ image: false, mediaType: 'application/pdf', title: att.filename, bytes, tokens }, fence && drawnFence(fence));
      }
      // `title` labels extracted-text sections so the model knows which file a passage is from.
      return bracketed(fence, {
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: fs.readFileSync(att.path).toString('base64') },
        title: att.filename,
      });
    }
    // Images go through the rectification registry: a new rectifier plugs in without a call-site edit.
    const result = await rectifyAttachment(att);
    if (!result) return dropped('could not be processed');
    if (result.freshlyApplied && result.agentNote) freshNotes.push(result.agentNote);
    return bracketed(fence, { type: 'image', source: { type: 'base64', media_type: result.mediaType, data: result.data.toString('base64') } });
  } catch {
    return dropped('could not be read');
  }
}
