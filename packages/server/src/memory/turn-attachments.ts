// Which stored rows show their pictures and PDFs, decided here by row id, and what those cost inside the fit. The
// blocks are added after assembly (`agent/v2/steps/assemble/attachments.ts` `injectAttachmentBlocks`), so each such
// row carries `attachmentTokens`, which `storedRowCost` adds, and its rendered message names it in `attachmentRows`.

import type { Message } from '@dojo/shared';
import { getDb } from '../db/connection.js';
import { estimateTokens, estimateTokensFromChars } from './budget.js';
import { messageTokens } from './lanes.js';
import { mediaNoteText } from './kept-row-view.js';
import { getModelCapabilities } from '../services/capabilities.js';
import { attachmentFenceOf, attachmentFenceTokens } from '../tools/inbound-fences.js';
import { recoveryRunStreak } from '../agent/shared-state.js';
import { servedIds } from './served-ask.js';

type Attachment = { filename: string; mimeType: string; size: number; category: string };

/** What a PDF costs as a document block, from its size alone: the JSON around it and its base64, which needs no escaping. */
export function pdfBlockTokens(filename: string, bytes: number): number {
  const envelope = JSON.stringify([{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: '' }, title: filename }]).length;
  return estimateTokensFromChars(envelope + 4 * Math.ceil(bytes / 3));
}

/** Cost of one attachment as injected inside `roomTokens`: a PDF by base64 size, an image at the boundary's
 *  ceiling (safe: injection may downscale, never enlarge), 0 without vision; over the room, its note. */
function attachmentTokens(att: Attachment, vision: boolean, roomTokens: number): number {
  const bytes = Number(att.size) || 0;
  let tokens: number;
  if (att.category === 'pdf') {
    tokens = pdfBlockTokens(att.filename, bytes);
  } else {
    if (!vision) return 0;
    tokens = messageTokens({ role: 'user', content: [{ type: 'image', source: { type: 'url', url: '' } }] as never });
  }
  if (tokens <= roomTokens) return tokens;
  const note = mediaNoteText({ image: att.category === 'image', mediaType: att.category === 'pdf' ? 'application/pdf' : att.mimeType, title: att.category === 'pdf' ? att.filename : undefined, bytes, tokens });
  return estimateTokens(JSON.stringify([{ type: 'text', text: note }]));
}

/** The rows that show their files: the person's rows since the agent's last plain answer, and every row the running
 *  turn serves, however old. Each is marked with the cost of its files (0 for a picture the model cannot see). */
export function chargeTurnAttachments(agentId: string, modelId: string, rows: Message[], roomTokens: number): Message[] {
  const lastAnswer = rows.map((m) => m.role === 'assistant' && !/"type":"tool_use"/.test(m.content)).lastIndexOf(true);
  const served = new Set(servedIds(agentId));
  const shown = rows.filter((m, i) => m.role === 'user' && (i > lastAnswer || served.has(m.id))).map((m) => m.id);
  if (shown.length === 0) return rows;
  const stored = getDb().prepare('SELECT id, attachments, inbound_meta FROM messages WHERE attachments IS NOT NULL AND id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(shown)) as Array<{ id: string; attachments: string; inbound_meta: string | null }>;
  if (stored.length === 0) return rows;
  const byId = new Map(stored.map((r) => [r.id, r]));
  const caps = getModelCapabilities(modelId);
  const vision = caps.length === 0 || caps.includes('vision');
  return rows.map((m) => {
    const row = byId.get(m.id);
    if (!row) return m;
    let atts: Attachment[];
    try { atts = JSON.parse(row.attachments) as Attachment[]; } catch { return m; }
    const files = atts.filter((a) => a.category === 'image' || a.category === 'pdf');
    if (files.length === 0) return m;
    // A contact's attachment is injected inside its fence; the fence head and end are in the charge too.
    const fence = attachmentFenceOf(row.inbound_meta, m.id);
    const fenceTokens = fence ? attachmentFenceTokens(fence) : 0;
    return { ...m, attachmentTokens: files.reduce((t, a) => t + attachmentTokens(a, vision, roomTokens) + fenceTokens, 0) } as Message;
  });
}

/** The field a rendered message carries for a charged row, so the assemble step finds its files by row id. */
export function attachmentRowsOf(m: Message & { attachmentTokens?: number }): { attachmentRows?: string[] } {
  return m.attachmentTokens === undefined ? {} : { attachmentRows: [m.id] };
}

/** The provider refused this agent's last request for its pictures: the next try goes without them. */
export function picturesRefused(agentId: string): boolean {
  const kind = recoveryRunStreak.get(agentId)?.kind;
  return kind === 'image_too_large_post_sips' || kind === 'image_too_many' || kind === 'unsupported_input';
}
