// Kept tool results: the whole of a result too long for the view, and the lookup by tool call id.
// A `tool` row and the wholes it points at are written as one unit, so a pointer never outlives its result.
// A result recorded without a kept copy is read from its own `tool` row, never copied.

import { getDb } from '../db/connection.js';
import { withUnit } from '../db/unit.js';
import { insertMessageIfAbsent, type NewMessage } from './message-store.js';
import { MAX_SEARCH_WORDS, searchWords } from './fts-query.js';
import { KEPT_ROW_PREFIX, KEPT_NOTE_PREFIX, argumentText, callInputText, contentBlocksOf, isMedia, keptRowText, oversizeMediaNote, pictureReferenceLine, viewPointeredRow, type StoredBlock } from './kept-row-view.js';
import { isIdenticalResultPointer } from '../agent/v2/repeat-rule.js';

export interface KeptWhole {
  toolUseId: string;
  toolName: string;
  content: string;
}

export function insertToolRowKeepingWhole(row: NewMessage & { id: string }, kept: readonly KeptWhole[]): void {
  if (kept.length === 0) {
    insertMessageIfAbsent(row);
    return;
  }
  withUnit(() => {
    if (insertMessageIfAbsent(row) === null) return;
    const keep = getDb().prepare(
      `INSERT OR IGNORE INTO kept_tool_results (message_id, tool_use_id, agent_id, tool_name, content)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const k of kept) keep.run(row.id, k.toolUseId, row.agentId, k.toolName, k.content);
  });
}

/** The pattern's words scored against this agent's newest 200 kept results (among those whose message is inside `since` and `before`, when given), one line per hit: ONE query scores and extracts, so a whole result never enters JavaScript. The words are folded to the shape SQLite `lower()` gives the kept text: the ASCII letters A to Z only, every other character as it is. */
export function searchKeptResults(agentId: string, pattern: string, limit: number, since?: string, before?: string): string[] {
  const words = [...new Set(searchWords(pattern))].slice(0, MAX_SEARCH_WORDS);
  if (words.length === 0) return [];
  const positions = words.map((_, i) => `instr(lower(content), ?) AS w${i}`).join(', ');
  const score = words.map((_, i) => `(w${i} > 0)`).join(' + ');
  const snippet = words.map((_, i) => `WHEN w${i} > 0 THEN substr(content, max(1, w${i} - 40), 80)`).join(' ');
  const first = words.map((_, i) => `WHEN w${i} > 0 THEN ${i}`).join(' ');
  const range = [
    since ? ['>=', since] : null,
    before ? ['<', before] : null,
  ].filter((r): r is string[] => r !== null);
  const dates = range.map(([op]) => ` AND (SELECT created_at FROM messages WHERE id = message_id) ${op} (unixepoch(?) * 1000)`).join('');
  const rows = getDb().prepare(
    `SELECT tool_use_id, tool_name, snippet, first_word FROM (
       SELECT tool_use_id, tool_name, rowid, CASE ${snippet} END AS snippet, CASE ${first} END AS first_word, (${score}) AS score
       FROM (SELECT tool_use_id, tool_name, rowid, content, ${positions}
             FROM kept_tool_results
             WHERE rowid IN (SELECT rowid FROM kept_tool_results WHERE agent_id = ?${dates} ORDER BY rowid DESC LIMIT 200) LIMIT 200))
     WHERE score > 0 ORDER BY score DESC, rowid DESC LIMIT ?`,
  ).all(...words.map((word) => word.replace(/[A-Z]/g, (letter) => letter.toLowerCase())), agentId, ...range.map(([, date]) => date), limit) as Array<{
    tool_use_id: string; tool_name: string | null; snippet: string; first_word: number;
  }>;
  return rows.map((row) => `[kept result of ${row.tool_name || 'a tool'}, id=${row.tool_use_id}] ...${row.snippet.replace(/\s+/g, ' ')}...`
    + ` call tool_result_read(id="${row.tool_use_id}", search="${words[row.first_word]}") to read it`);
}

export interface FoundResult {
  content: string;
  toolName: string | null;
  /** Never cut: the call that produced it showed all of this in its own answer. */
  shownWhole?: true;
}

/** The text of a stored `tool_result` block: a string, or the text parts and picture references of a content array. */
function blockText(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  const texts = content
    .map((b) => {
      if (!b || typeof b !== 'object') return null;
      const block = b as StoredBlock;
      return block.type === 'text' && typeof block.text === 'string' ? block.text : pictureReferenceLine(block);
    })
    .filter((t): t is string => typeof t === 'string');
  return texts.length > 0 ? texts.join('\n') : null;
}

export function findToolResult(agentId: string, toolUseId: string): FoundResult | null {
  const db = getDb();
  // `msg:<id>`: a stored row too long for the view (`kept-row-view.ts`); the row is the whole.
  if (toolUseId.startsWith(KEPT_ROW_PREFIX)) return findKeptRow(agentId, toolUseId.slice(KEPT_ROW_PREFIX.length));
  // A note the summaries lane showed as its pointer is read whole here.
  if (toolUseId.startsWith(KEPT_NOTE_PREFIX)) {
    const note = db.prepare('SELECT content FROM summaries WHERE agent_id = ? AND id = ?').get(agentId, toolUseId.slice(KEPT_NOTE_PREFIX.length)) as { content: string } | undefined;
    return note ? { content: note.content, toolName: null } : null;
  }
  const kept = db.prepare(
    `SELECT content, tool_name FROM kept_tool_results WHERE agent_id = ? AND tool_use_id = ?
     ORDER BY rowid DESC LIMIT 1`,
  ).get(agentId, toolUseId) as { content: string; tool_name: string | null } | undefined;
  if (kept) return { content: kept.content, toolName: kept.tool_name };

  // Newest first: a pointer in the live view names a recent row, so the walk stops early.
  const needle = `"tool_use_id":${JSON.stringify(toolUseId)}`;
  const row = db.prepare(
    `SELECT content FROM messages WHERE agent_id = ? AND role = 'tool' AND instr(content, ?) > 0
     ORDER BY seq DESC LIMIT 1`,
  ).get(agentId, needle) as { content: string } | undefined;
  if (!row) return null;
  try {
    const blocks = JSON.parse(row.content) as Array<{ type?: string; tool_use_id?: string; content?: unknown }>;
    const block = Array.isArray(blocks) ? blocks.find((b) => b?.type === 'tool_result' && b.tool_use_id === toolUseId) : undefined;
    const text = block ? blockText(block.content) : null;
    return text === null ? null : { content: text, toolName: null, ...(isIdenticalResultPointer(text) ? {} : { shownWhole: true as const }) };
  } catch {
    return null;
  }
}

/**
 * The whole of a row named `msg:<id>` (or one block of it, `msg:<id>#<block>[.<argument>]`), read only when
 * this agent's current view pointered that row (`viewPointeredRow`): never wider than what the view showed.
 */
function findKeptRow(agentId: string, handle: string): FoundResult | null {
  const read = (id: string): string | null => (viewPointeredRow(agentId, id)
    ? (getDb().prepare('SELECT content FROM messages WHERE agent_id = ? AND id = ?').get(agentId, id) as { content: string } | undefined)?.content ?? null
    : null);
  const whole = read(handle);
  if (whole !== null) {
    const blocks = contentBlocksOf(whole);
    // A row with no text reads each image/document as its note and each picture reference as its line, never its base64.
    return { content: blocks ? keptRowText(blocks) ?? blocks.map((b) => (isMedia(b) ? String(oversizeMediaNote(b).text) : pictureReferenceLine(b) ?? JSON.stringify(b))).join('\n') : whole, toolName: null };
  }
  // `msg:<id>#<n>`: text block n or call n's whole input; `#<n>.<argument>`: one argument of call n.
  const named = /^(.+?)#(\d+)(?:\.(.+))?$/.exec(handle);
  const row = named ? read(named[1]) : null;
  const block = row === null ? undefined : contentBlocksOf(row)?.[Number(named![2])];
  const arg = named?.[3];
  if (block?.type === 'text' && typeof block.text === 'string' && arg === undefined) return { content: block.text, toolName: null };
  if (block?.type !== 'tool_use') return null;
  const input = block.input as Record<string, unknown> | undefined;
  const toolName = typeof block.name === 'string' ? block.name : null;
  if (arg === undefined) return { content: callInputText(input), toolName };
  return input && typeof input === 'object' && Object.prototype.hasOwnProperty.call(input, arg) ? { content: argumentText(input[arg]), toolName } : null;
}
