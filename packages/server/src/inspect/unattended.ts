// One home for "what ran without him": the turns an agent ran that the owner did not start at the
// dashboard or by voice, newest first, naming its cause and its end. Facts only, no model call.

import { classifyTool } from '@dojo/shared';
import type { UnattendedTurn } from '@dojo/shared';
import { getReadOnlyDb } from '../db/connection.js';

interface TurnRow {
  agentId: string; agentName: string | null; turnNumber: number; startedAt: string;
  rootKind: string | null; kind: string | null; rootId: string | null;
  channel: string | null; exitReason: string | null;
}

interface ToolRow { agentId: string; turnNumber: number; content: string; }

/** The key that ties a message row to its listed turn: agent id and turn number together. */
const turnKey = (agentId: string, turnNumber: number): string => JSON.stringify([agentId, turnNumber]);

/** How each channel is named on the page; a channel outside this set reads `a message`. */
const CHANNEL_WORDS: Readonly<Record<string, string>> = {
  imessage: 'iMessage', sms: 'SMS', email: 'Email', teams: 'Teams', phone: 'phone',
};

/** What started the turn, in the owner's words: the fired schedule's title, the message's
 *  channel, the kind of the caller, or nothing known. */
function originWords(row: TurnRow): string {
  if (row.rootKind === 'occurrence') {
    const title = getReadOnlyDb()
      .prepare('SELECT p.title FROM work o JOIN work p ON p.id = o.parent_id WHERE o.id = ?')
      .get(row.rootId) as { title: string | null } | undefined;
    return title?.title ? `a schedule: "${title.title}"` : 'a schedule';
  }
  if (row.rootKind === 'ask') {
    const word = row.channel ? CHANNEL_WORDS[row.channel] : undefined;
    return word ? `a message by ${word}` : 'a message';
  }
  if (row.rootKind === 'a2a' || row.kind === 'a2a') return 'another agent';
  if (row.rootKind === 'engine' || row.kind === 'engine') return 'the Dojo itself';
  return 'unknown';
}

/** How the turn ended: an open turn is still running, a stop is stopped, the calm exits are
 *  finished, and every other reason is cut short. */
function endedWords(exitReason: string | null): UnattendedTurn['ended'] {
  if (exitReason === null) return 'still running';
  if (exitReason === 'stop') return 'stopped';
  return new Set(['answered', 'no_reply_intended', 'park', 'handoff']).has(exitReason) ? 'finished' : 'cut short';
}

/** The tool names each listed turn used, keyed on agent and turn number, in first-seen order.
 *  The names come from the `tool_use` blocks of the turn's own assistant rows, the same blocks
 *  the chat's pills read; a row that does not parse adds nothing. */
function toolNamesByTurn(rows: ToolRow[]): Map<string, string[]> {
  const names = new Map<string, string[]>();
  for (const row of rows) {
    let blocks: unknown;
    try {
      blocks = JSON.parse(row.content);
    } catch {
      continue;
    }
    if (!Array.isArray(blocks)) continue;
    const key = turnKey(row.agentId, row.turnNumber);
    const list = names.get(key) ?? [];
    for (const block of blocks) {
      const b = block as { type?: unknown; name?: unknown; input?: unknown } | null;
      if (!b || b.type !== 'tool_use' || typeof b.name !== 'string') continue;
      if (classifyTool(b.name, b.input as Record<string, unknown> | undefined) === 'bookkeeping') continue;
      if (!list.includes(b.name)) list.push(b.name);
    }
    names.set(key, list);
  }
  return names;
}

export function unattendedWork(sinceMs: number): UnattendedTurn[] {
  const rows = getReadOnlyDb().prepare(`
    SELECT t.agent_id AS agentId, a.name AS agentName, t.turn_number AS turnNumber,
           t.started_at AS startedAt, t.root_kind AS rootKind, t.kind, t.root_id AS rootId,
           m.channel, t.exit_reason AS exitReason
      FROM turns t
      LEFT JOIN agents a ON a.id = t.agent_id
      LEFT JOIN messages m ON m.id = t.source_message_id
     WHERE t.started_at >= datetime(? / 1000, 'unixepoch')
       AND COALESCE(m.channel, '') NOT IN ('dashboard', 'voice')
       AND (t.effectful_calls > 0 OR t.answered = 1)
     ORDER BY t.started_at DESC
     LIMIT 200
  `).all(sinceMs) as TurnRow[];
  const pairs = rows.map(() => '(?, ?)').join(', ');
  const toolRows = rows.length === 0 ? [] : getReadOnlyDb().prepare(
    `SELECT agent_id AS agentId, turn_number AS turnNumber, content
       FROM messages
      WHERE role = 'assistant'
        AND (agent_id, turn_number) IN (${pairs})
        AND content LIKE '%"tool_use"%'`,
  ).all(...rows.flatMap((r) => [r.agentId, r.turnNumber])) as ToolRow[];
  const tools = toolNamesByTurn(toolRows);
  return rows.map((r) => ({
    agentId: r.agentId, agentName: r.agentName ?? r.agentId, turnNumber: r.turnNumber,
    startedAt: r.startedAt, origin: originWords(r), tools: tools.get(turnKey(r.agentId, r.turnNumber)) ?? [],
    ended: endedWords(r.exitReason),
  }));
}