// OPEN A PROOF ITEM: what a decider reads before it decides, and the durable record that it did.
// A file is read as the worker would read it (`agent/permissions.ts`, through `fileFacts`); a message is
// its recorded text; every other kind is the record the hand-in door resolved. Each open that shows its item appends
// `proof_opened`, which `decide` reads: an approval needs every item opened by its decider.
import { getDb } from '../../db/connection.js';
import { fenceEnd, fenceRanges } from '../../tools/external-content.js';
import { SENT_TEXT_MAX_CHARS } from '../../receipts/store.js';
import { appendWorkEvent } from '../store.js';
import { fileFacts, EXCERPT_BYTES } from './file-facts.js';
import { latestHandIn, workerOf } from './record.js';
import { proofLines } from './proof.js';
import { DELIVERY_WORDS, type ResolvedItem } from './proof-kinds.js';

export type OpenResult = { ok: true; text: string } | { ok: false; text: string };

/** What is shown of a proof, saying so when it is only the start of the whole. */
const startOf = (shown: string, size: number, unit: string): string => (shown && size > EXCERPT_BYTES
  ? `${shown}\n\n[Engine note: only this view ends here. It shows the first ${EXCERPT_BYTES} of ${size} ${unit}; the proof itself goes on.]` : shown);

/** What the item shows now; a file that is gone or unreadable shows nothing and says why. */
function contentOf(worker: string, item: ResolvedItem): OpenResult {
  if (item.kind === 'file') {
    const f = fileFacts(worker, item.ref);
    if (!f.ok) return { ok: false, text: f.why };
    const changed = f.facts.sha256 === item.facts.sha256 ? '' : 'The file has changed since it was handed in; this is it as it is now.\n';
    return { ok: true, text: changed + startOf(f.facts.excerpt, f.facts.size, 'bytes') };
  }
  if (item.kind === 'delivery') {
    const d = getDb().prepare(
      `SELECT ${DELIVERY_WORDS} AS text, m.id IS NULL AND d.payload_json IS NULL AS fromReceipt FROM deliveries d
         LEFT JOIN messages m ON m.id = d.message_id LEFT JOIN tool_receipts r ON r.id = d.receipt_id WHERE d.id = ?`,
    ).get(item.ref) as { text: string | null; fromReceipt: number } | undefined;
    const text = d?.text ?? '(no recorded text)';
    if (d?.text && d.fromReceipt) return { ok: true, text: `${text}\n\n[Engine note: the record keeps at most the first ${SENT_TEXT_MAX_CHARS} characters of this message; the message itself may go on.]` };
    // Another's words the cut left open are closed, so the engine's note never reads as part of them.
    const open = fenceRanges(text).find((f) => f.headStart < EXCERPT_BYTES && f.endEnd > EXCERPT_BYTES);
    const end = open ? `\n${fenceEnd(open.kind, open.code)}` : '';
    return { ok: true, text: startOf(text.slice(0, EXCERPT_BYTES) + end, text.length, 'characters') };
  }
  return { ok: true, text: JSON.stringify(item.facts, null, 2) };
}

/** Open item `index` (0-based) of the row's waiting hand-in, as `agentId`. */
export function openProof(agentId: string, workId: string, index: number): OpenResult {
  const state = (getDb().prepare('SELECT state FROM work WHERE id = ?').get(workId) as { state: string } | undefined)?.state;
  const handIn = state === 'handed_in' ? latestHandIn(workId) : null;
  if (!handIn) return { ok: false, text: `Refused: ${workId} has no hand-in waiting for a decision, so there is no proof to open.` };
  const item = handIn.items[index];
  if (!Number.isInteger(index) || !item) {
    return { ok: false, text: `Refused: the hand-in of ${workId} has items 0 to ${handIn.items.length - 1}; there is no item ${index}.` };
  }
  const content = contentOf(workerOf(workId), item);
  if (!content.ok) {
    return { ok: false, text: `Refused: item ${index} of ${workId} cannot be opened: ${content.text}. Proof nobody can read cannot be approved: `
      + `send the work back with work_validate(action="decide", task_id="${workId}", verdict="send_back", reason=...) and name the file.` };
  }
  appendWorkEvent(workId, 'proof_opened', agentId, { hand_in: handIn.eventId, index, kind: item.kind, ref: item.ref });
  return { ok: true, text: `Item ${index} of ${handIn.items.length}: ${proofLines([item])[0]}\n\n${content.text}` };
}

/** Has `agentId` opened every item of the row's newest hand-in? */
export function openedEveryItem(agentId: string, workId: string): { ok: true } | { ok: false; unopened: number[] } {
  const handIn = latestHandIn(workId);
  if (!handIn) return { ok: false, unopened: [] };
  const opened = new Set((getDb().prepare(
    `SELECT DISTINCT json_extract(payload, '$.index') AS i FROM work_events
      WHERE work_id = ? AND kind = 'proof_opened' AND actor = ? AND json_extract(payload, '$.hand_in') = ?`,
  ).all(workId, agentId, handIn.eventId) as Array<{ i: number }>).map((r) => r.i));
  const unopened = handIn.items.map((_, i) => i).filter((i) => !opened.has(i));
  return unopened.length === 0 ? { ok: true } : { ok: false, unopened };
}
