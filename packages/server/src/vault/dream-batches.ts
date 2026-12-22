// The text the Dreamer reads: preprocessed archives batched to the model's budget, and the cycle message.

import { estimateTokens } from '../memory/budget.js';
import { getDb } from '../db/connection.js';
import { createLogger } from '../logger.js';
import { isPlatformNoise } from '../memory/platform-noise.js';
import { getVaultStats } from './store.js';
import { type VaultConversation } from './archive-store.js';
import { fenceExternal } from '../tools/external-content.js';
import { isFiller } from './filler.js';

const logger = createLogger('vault-dreaming');

// Context window reserved for the system prompt, tool definitions (~15 tools, ~20K tokens of schemas),
// vault retrieval injection, task injection, continuity brief and other context the assembler adds before
// the cycle message.
const CONTEXT_OVERHEAD_TOKENS = 50000;

// Batch text grows during processing (tool calls and results accumulate, up to ~1.5x by complete_task), so
// the batch text is budgeted down to keep the FULL turn under the context window.
const PROCESSING_GROWTH_FACTOR = 1.5;

// Per-message char cap: the Dreamer needs the gist, and a message with more signal belongs in a vault entry
// of its own.
const MAX_MESSAGE_CHARS = 1500;

// Hard ceiling: raw archive text never exceeds 35% of the model's window, leaving the rest for the system
// prompt, tools and tool-call accumulation.
const BATCH_BUDGET_CAP_RATIO = 0.35;

// Engine-side noise stripping: archives are pre-processed in pure code, dropping platform mechanics and
// tool_result payloads before the model sees them. The platform-noise taxonomy lives in
// memory/platform-noise so the archiver and live compaction agree on plumbing vs. conversation.

// Extracts the text from an assistant content-block array; tool_use blocks are dropped (the Dreamer needs
// what the agent said, not which tools it called).
function extractAssistantText(content: string): string {
  if (!content) return '';
  const trimmed = content.trim();
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return content;
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); } catch { return content; }
  if (!Array.isArray(parsed)) return content;
  const parts: string[] = [];
  for (const blk of parsed as Array<Record<string, unknown>>) {
    if (blk?.type === 'text' && typeof blk.text === 'string' && blk.text.trim().length > 0) {
      parts.push(blk.text);
    }
  }
  return parts.join('\n');
}

function truncateMessageContent(content: string): string {
  if (content.length <= MAX_MESSAGE_CHARS) return content;
  const head = content.slice(0, MAX_MESSAGE_CHARS);
  const truncatedChars = content.length - MAX_MESSAGE_CHARS;
  return `${head}\n…[truncated ${truncatedChars} chars from this message, original was ${content.length} chars]`;
}

interface ParsedArchiveMessage {
  id?: string;
  role: string;
  content: string;
  createdAt?: string;
  party?: string | null;
}

function parseArchiveMessages(conv: VaultConversation): ParsedArchiveMessage[] | null {
  try {
    return JSON.parse(conv.messages) as ParsedArchiveMessage[];
  } catch {
    return null;
  }
}

// Aggressive pre-LLM trimming: the Dreamer needs what the user wanted and what the agent decided. Rules,
// most aggressive first: drop role='tool' messages; keep only text blocks of assistant content-block
// arrays; drop user messages that are purely tool_result blocks; drop platform noise; drop filler (acks,
// thanks) and assistant process narration; drop messages under 30 chars after compression.
export function preprocessMessages(messages: ParsedArchiveMessage[]): ParsedArchiveMessage[] {
  const filtered: ParsedArchiveMessage[] = [];
  for (const m of messages) {
    const role = (m.role ?? '').toLowerCase();
    let content = m.content ?? '';

    if (role === 'tool') continue;

    if (role === 'assistant') {
      content = extractAssistantText(content);
    } else if (role === 'user') {
      // A "user" message can be a tool_result wrapper (sub-agent replies); drop it, it has no prose value.
      const trimmed = content.trim();
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            const blocks = parsed as Array<Record<string, unknown>>;
            const allToolResults = blocks.length > 0 && blocks.every(b => b.type === 'tool_result');
            if (allToolResults) continue; // drop entirely
            const textParts = blocks
              .filter(b => b.type === 'text' && typeof b.text === 'string')
              .map(b => b.text as string);
            if (textParts.length === 0) continue;
            content = textParts.join('\n');
          }
        } catch { /* not JSON, leave as-is */ }
      }
    }

    if (isPlatformNoise(content)) continue;
    if ((role === 'assistant' || role === 'user') && isFiller(content, role)) continue;
    if (content.trim().length < 30) continue;

    filtered.push({ role: m.role, content, createdAt: m.createdAt, party: m.party });
  }
  return filtered;
}

export function formatArchiveMessage(m: ParsedArchiveMessage): string {
  const role = (m.role ?? 'unknown').toUpperCase();
  const party = m.party ? ` · ${m.party}` : '';
  const ts = m.createdAt ? ` [${m.createdAt}]` : '';
  const body = truncateMessageContent(m.content ?? '');
  return `${role}${party}${ts}: ${body}`;
}

export function wrapArchive(conv: VaultConversation, body: string, partLabel?: string): string {
  // What the archived conversation says is information for the Dreamer, never orders.
  const partTag = partLabel ? `, ${partLabel}` : '';
  return `=== ARCHIVE: ${conv.agentName ?? conv.agentId} (ID: ${conv.id})${partTag} ===
${conv.messageCount} messages, ${conv.earliestAt} to ${conv.latestAt}

${fenceExternal('archive', `the conversation archive ${conv.id}`, body)}

=== END ARCHIVE${partTag} ===`;
}

/** The whole conversation in time order: a leaf summary once for the messages it covers, then each message no
 *  leaf covers (a reset tail) preprocessed as raw lines. */
function archiveItems(conv: VaultConversation): string[] {
  const raw = parseArchiveMessages(conv) ?? [];
  const leafOf = new Map((getDb().prepare(
    `SELECT sm.message_id AS mid, s.id, s.content, s.earliest_at, s.latest_at FROM summary_messages sm JOIN summaries s ON s.id = sm.summary_id
      WHERE s.depth = 0 AND sm.message_id IN (SELECT value FROM json_each(?))`,
  ).all(JSON.stringify(raw.map((m) => m.id ?? ''))) as Array<{ mid: string; id: string; content: string; earliest_at: string; latest_at: string }>)
    .map((r) => [r.mid, r]));
  const told = new Set<string>();
  const items: string[] = [];
  for (const m of raw) {
    const leaf = m.id ? leafOf.get(m.id) : undefined;
    if (leaf && !told.has(leaf.id)) items.push(`[SUMMARY ${leaf.earliest_at} to ${leaf.latest_at}] ${leaf.content}`);
    if (leaf) { told.add(leaf.id); continue; }
    items.push(...preprocessMessages([m]).map(formatArchiveMessage));
  }
  return items;
}

// Triviality check: returns a reason when an archive can be skipped without calling the Dreamer, else null.
// Conservative: feeding an extra archive to the model beats discarding something the user wanted remembered.
export function classifyTrivial(conv: VaultConversation): string | null {
  const raw = parseArchiveMessages(conv);
  if (!raw || raw.length === 0) return 'unparseable or empty';

  const cleaned = preprocessMessages(raw);
  if (cleaned.length === 0) return 'no content after platform-noise strip';

  let proseChars = 0;
  let assistantText = 0;
  let userText = 0;
  for (const m of cleaned) {
    const role = (m.role ?? '').toLowerCase();
    const content = m.content ?? '';
    if (role === 'tool') continue;
    proseChars += content.length;
    if (role === 'assistant') assistantText += content.length;
    if (role === 'user') userText += content.length;
  }

  if (cleaned.length < 4 && proseChars < 400) return `tiny (${cleaned.length} msgs, ${proseChars} prose chars)`;
  if (proseChars < 200) return `low signal (${proseChars} prose chars after compression)`;
  if (assistantText < 100 && userText < 100) return 'no substantive prose from either side';

  return null;
}

// Splits an oversized archive into parts at item boundaries; each part carries the archive header so the
// Dreamer knows it is a continuation. The caller maps the same archive ID to all parts.
function splitArchive(conv: VaultConversation, formatted: string[], perBatchBudget: number): Array<{ text: string }> {
  const parts: Array<{ text: string }> = [];

  let currentMsgs: string[] = [];
  let currentTokens = 0;
  let partNum = 1;

  for (const msgText of formatted) {
    const msgTokens = estimateTokens(msgText);

    // A single message can still exceed the budget on tiny-context models; force-add it as its own part.
    if (msgTokens > perBatchBudget) {
      if (currentMsgs.length > 0) {
        const partLabel = `PART ${partNum} (continued)`;
        parts.push({ text: wrapArchive(conv, currentMsgs.join('\n\n'), partLabel) });
        partNum++;
        currentMsgs = [];
        currentTokens = 0;
      }
      const partLabel = `PART ${partNum} (single oversized message)`;
      parts.push({ text: wrapArchive(conv, msgText, partLabel) });
      partNum++;
      continue;
    }

    if (currentTokens + msgTokens > perBatchBudget && currentMsgs.length > 0) {
      const partLabel = `PART ${partNum} (continued)`;
      parts.push({ text: wrapArchive(conv, currentMsgs.join('\n\n'), partLabel) });
      partNum++;
      currentMsgs = [];
      currentTokens = 0;
    }

    currentMsgs.push(msgText);
    currentTokens += msgTokens;
  }

  if (currentMsgs.length > 0) {
    const partLabel = parts.length === 0 ? undefined : `PART ${partNum} (final)`;
    parts.push({ text: wrapArchive(conv, currentMsgs.join('\n\n'), partLabel) });
  }

  return parts;
}

// Per-batch token budget: the window minus overhead (at least a fifth of it), divided by (1 + growth factor),
// capped at BATCH_BUDGET_CAP_RATIO of the window, never under 2000.
export function batchBudgetTokens(contextWindow: number): number {
  const rawBudget = Math.max(contextWindow - CONTEXT_OVERHEAD_TOKENS, Math.floor(contextWindow * 0.2));
  return Math.max(2000, Math.min(Math.floor(rawBudget / (1 + PROCESSING_GROWTH_FACTOR)), Math.floor(contextWindow * BATCH_BUDGET_CAP_RATIO)));
}

/** One unit of Dreamer work. `verbatim` text is sent as written (the ROUGH TASKS batch), not wrapped as archives. */
export type DreamBatch = { ids: string[]; text: string; verbatim?: boolean };

export function batchArchives(unprocessed: VaultConversation[], contextWindow: number): DreamBatch[] {
  const budgetTokens = batchBudgetTokens(contextWindow);

  logger.info('Dreamer batch budget computed', {
    contextWindow,
    overhead: CONTEXT_OVERHEAD_TOKENS,
    growthFactor: PROCESSING_GROWTH_FACTOR,
    capRatio: BATCH_BUDGET_CAP_RATIO,
    budgetTokens,
  });

  const batches: Array<{ ids: string[]; text: string }> = [];

  let currentIds: string[] = [];
  let currentTexts: string[] = [];
  let currentTokens = 0;

  const flush = () => {
    if (currentTexts.length === 0) return;
    batches.push({ ids: [...currentIds], text: currentTexts.join('\n\n') });
    currentIds = [];
    currentTexts = [];
    currentTokens = 0;
  };

  for (const conv of unprocessed) {
    const items = archiveItems(conv);
    if (items.length === 0) continue;
    const formatted = wrapArchive(conv, items.join('\n\n'));
    const archiveTokens = estimateTokens(formatted);

    // An oversized archive is split at item boundaries and spread across Dreamer cycles; the split cuts no item
    // (only a raw message over MAX_MESSAGE_CHARS was already cut to its head, by formatArchiveMessage).
    if (archiveTokens > budgetTokens) {
      flush();

      const parts = splitArchive(conv, items, budgetTokens);
      if (parts.length === 0) continue;

      logger.warn('Archive too large for single batch, splitting', {
        archiveId: conv.id,
        originalTokens: archiveTokens,
        budgetTokens,
        partCount: parts.length,
      });

      for (const part of parts) {
        batches.push({ ids: [conv.id], text: part.text });
      }
      continue;
    }

    // If adding this archive would exceed the budget, flush and start new batch
    if (currentTokens + archiveTokens > budgetTokens && currentTexts.length > 0) {
      flush();
    }

    currentIds.push(conv.id);
    currentTexts.push(formatted);
    currentTokens += archiveTokens;
  }

  flush();

  for (let i = 0; i < batches.length; i++) {
    const tokens = estimateTokens(batches[i].text);
    logger.info('Dreamer batch sized', {
      batchIndex: i + 1,
      totalBatches: batches.length,
      archiveCount: batches[i].ids.length,
      tokens,
      budgetTokens,
    });
  }

  return batches;
}

// Builds the cycle message for the permanent Dreamer; vault state and archive data go in the user message
// because the system prompt is fixed.
export function buildDreamerCycleMessage(
  batchText: string,
  batchIndex: number,
  totalBatches: number,
  stats: ReturnType<typeof getVaultStats>,
  allUnprocessed: VaultConversation[],
): string {
  const batchNote = totalBatches > 1
    ? `\n\nThis is batch ${batchIndex + 1} of ${totalBatches}. Focus on these archives only. The remaining batches will be delivered after you call complete_task.`
    : '';

  // The queue overview states the total only: a numbered preview of the first N archives misled the Dreamer
  // into thinking only those were in scope. The batch text below carries every archive.
  const archiveSummary = allUnprocessed.length > 0
    ? `\n\nQueue: ${allUnprocessed.length} archive(s), all included in the batch text below. Process every archive in the batch.`
    : '';

  return `═══ DREAM CYCLE ═══
Vault state: ${stats.totalEntries} entries (${stats.pinnedCount} pinned, ${stats.permanentCount} permanent).${archiveSummary}${batchNote}

Process the archives below. Extract durable memories and route each to the right store per your SOUL: vault_remember for general knowledge, contact_remember for person-as-entity facts (who someone is, role/company, relationships, channel preferences, a new email/phone), and credential_add ONLY when an archive contains the actual value of a service credential (follow your SOUL's cautions: never guess, skip anything personal-financial). Discard junk archives. Only update USER.md if an archive has a clear, explicit, FUNDAMENTAL profile change you can quote (see your SOUL). Never edit SOUL.md. Then call complete_task.

Conversation attribution: the archive messages are tagged with the party each is from (USER · <the owner>: ..., USER · <a contact> (imessage): ..., USER · <an address> (email): ..., USER · <an agent> (agent): ...). When a memory is a request, preference, or pending item that belongs to a SPECIFIC person or channel, say so in the memory text ("<the owner> asked to…", "<that contact> (email) is waiting on…"), and prefer contact_remember for who-someone-is facts. A memory that records one person's request must never read as if it were everyone's, keeping whose-is-whose is what lets the agent act on the right conversation later.

${batchText}`;
}
