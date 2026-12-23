// The assemble step's tail append: the person's own attachments, past the volatile boundary.

import fs from 'node:fs';
import type Anthropic from '@anthropic-ai/sdk';
import type { AssembledContext } from '../../../../memory/assembler.js';
import { insertMessageIfAbsent } from '../../../../memory/message-store.js';
import { broadcast } from '../../../../gateway/ws.js';
import { v4 as uuidv4 } from 'uuid';
import { createLogger } from '../../../../logger.js';
import { getDb } from '../../../../db/connection.js';
import { attachmentFenceOf, bracketed, droppedAttachmentNote } from '../../../../tools/inbound-fences.js';
import { rectifyAttachment, type AttachmentInput } from '../../../input-rectification.js';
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
  const freshNotes = injectAttachmentBlocks(messages, agentId);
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

// This turn's user messages get their own pictures and PDFs as blocks; returns the fresh rectification notes.
export function injectAttachmentBlocks(
  messages: Array<{ role: 'user' | 'assistant'; content: string | Anthropic.ContentBlockParam[] }>,
  agentId: string,
): string[] {
  const db = getDb();
  const freshNotes: string[] = [];

  // Exact-content matching is unreliable: framing is prepended after the row is stored, so match by
  // content SUFFIX (the DB content is the END of the wrapped message), which also covers rows from
  // before resets and stops. Fetch recent 10, reverse: processing is oldest-first, so two
  // byte-identical texts with DIFFERENT attachments pair oldest-message to oldest-row: no file swap.
  const recentDbMsgs = (db.prepare(`
    SELECT id, content, attachments, inbound_meta FROM messages
    WHERE agent_id = ? AND role = 'user' AND attachments IS NOT NULL
    ORDER BY created_at DESC, rowid DESC LIMIT 10
  `).all(agentId) as Array<{ id: string; content: string; attachments: string; inbound_meta: string | null }>).reverse();

  if (recentDbMsgs.length === 0) return freshNotes;

  // Rows already injected: a cheap defense against the same row's files attaching twice.
  const usedDbIds = new Set<string>();

  // Index of the earliest message still in THIS turn: a clean text-only assistant ends a turn;
  // an assistant holding tool_use is mid-loop (a tool_result and another model call follow), so
  // anything before it is in-turn. Scoping by "next assistant" instead is the bug: it reads a
  // mid-loop assistant as a boundary and drops the image, so the model answers that none came.
  let turnStartIndex = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'assistant') continue;
    const content = m.content;
    const hasToolUse = Array.isArray(content)
      && content.some((b) => (b as { type?: string }).type === 'tool_use');
    if (!hasToolUse) {
      // Plain assistant text: the prior turn ended here; anything after index i is the current turn.
      turnStartIndex = i + 1;
      break;
    }
  }

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role !== 'user' || typeof msg.content !== 'string') continue;

    // Only this turn's user messages get attachments: older ones shaped a prior reply, re-injecting
    // floods context. Within the turn every message keeps its files, the trigger message included.
    if (i < turnStartIndex) continue;

    const exact = recentDbMsgs.find(
      (r) => !usedDbIds.has(r.id) && r.content === msg.content,
    );
    const dbMsg =
      exact ??
      recentDbMsgs.find(
        (r) =>
          !usedDbIds.has(r.id) &&
          r.content.length > 0 &&
          (msg.content as string).endsWith(r.content),
      );

    if (!dbMsg) continue;
    usedDbIds.add(dbMsg.id);

    let attachments: AttachmentInput[];
    try {
      attachments = JSON.parse(dbMsg.attachments);
    } catch { continue; }

    const imageAttachments = attachments.filter(a => a.category === 'image');
    const pdfAttachments = attachments.filter(a => a.category === 'pdf');

    if (imageAttachments.length === 0 && pdfAttachments.length === 0) continue;
    const fence = attachmentFenceOf(dbMsg.inbound_meta, dbMsg.id);   // a contact's file is fenced (tools/inbound-fences.ts)

    const blocks: Anthropic.ContentBlockParam[] = [];

    if (msg.content) {
      blocks.push({ type: 'text', text: msg.content });
    }

    // Image blocks go through the rectification registry: a new rectifier plugs in without a call-site edit.
    for (const img of imageAttachments) {
      try {
        if (!fs.existsSync(img.path)) {
          blocks.push(droppedAttachmentNote(fence, 'image', img.filename, 'is missing on disk'));
          continue;
        }
        const result = rectifyAttachment(img);
        if (!result || !result.kept || !result.data || !result.mediaType) {
          blocks.push(droppedAttachmentNote(fence, 'image', img.filename, 'could not be processed'));
          continue;
        }
        blocks.push(...bracketed(fence, {
          type: 'image',
          source: {
            type: 'base64',
            media_type: result.mediaType,
            data: result.data.toString('base64'),
          },
        }));
        if (result.freshlyApplied && result.agentNote) {
          // Surface fresh rectifications so the caller persists a one-shot note for the user;
          // the rectifier formatted the message, the caller only wraps and broadcasts it.
          freshNotes.push(result.agentNote);
        }
      } catch {
        blocks.push(droppedAttachmentNote(fence, 'image', img.filename, 'could not be read'));
      }
    }

    // PDF blocks; `title` labels extracted-text sections so the model knows which file a passage is from.
    for (const pdf of pdfAttachments) {
      try {
        if (!fs.existsSync(pdf.path)) {
          blocks.push(droppedAttachmentNote(fence, 'PDF', pdf.filename, 'is missing on disk'));
          continue;
        }
        const data = fs.readFileSync(pdf.path).toString('base64');
        blocks.push(...bracketed(fence, {
          type: 'document',
          source: {
            type: 'base64',
            media_type: 'application/pdf',
            data,
          },
          title: pdf.filename,
        } as Anthropic.ContentBlockParam));
      } catch {
        blocks.push(droppedAttachmentNote(fence, 'PDF', pdf.filename, 'could not be read'));
      }
    }

    messages[i] = { role: 'user', content: blocks };
  }

  return freshNotes;
}
