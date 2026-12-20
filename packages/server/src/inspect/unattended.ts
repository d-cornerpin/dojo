// One home for "what ran without him": the turns an agent ran that the owner did not start at the
// dashboard or by voice, newest first, naming its cause and its end. Facts only, no model call.

import { classifyTool } from '@dojo/shared';
import type { UnattendedTurn } from '@dojo/shared';
import { getReadOnlyDb } from '../db/connection.js';
import { channelWord } from '../memory/thread-channel.js';

interface TurnRow {
  agentId: string; agentName: string | null; turnNumber: number; startedAt: string;
  rootKind: string | null; kind: string | null; scheduleTitle: string | null;
  channel: string | null; exitReason: string | null;
}

interface ToolRow { agentId: string; turnNumber: number; content: string; }

const turnKey = (agentId: string, turnNumber: number): string => JSON.stringify([agentId, turnNumber]);

/** What started the turn, in the owner's words. */
function originWords(row: TurnRow): string {
  if (row.rootKind === 'occurrence') {
    return row.scheduleTitle ? `a schedule: "${row.scheduleTitle}"` : 'a schedule';
  }
  if (row.rootKind === 'ask') {
    const word = row.channel ? channelWord(row.channel) : undefined;
    return word ? `a message by ${word}` : 'a message';
  }
  if (row.rootKind === 'a2a' || row.kind === 'a2a') return 'another agent';
  if (row.rootKind === 'engine' || row.kind === 'engine') return 'the Dojo itself';
  return 'unknown';
}

/** How the turn ended: open is running, stop is stopped, calm exits are finished, the rest cut short. */
function endedWords(exitReason: string | null): UnattendedTurn['ended'] {
  if (exitReason === null) return 'still running';
  if (exitReason === 'stop') return 'stopped';
  return new Set(['answered', 'no_reply_intended', 'park', 'handoff']).has(exitReason) ? 'finished' : 'cut short';
}

/** Tool names per turn from its own `tool_use` blocks (the chat pills' source); an unparsable row adds nothing. */
function toolNamesByTurn(rows: ToolRow[]): Map<string, string[]> {
  const names = new Map<string, string[]>();
  for (const row of rows) {
    let blocks: unknown = null;
    try { blocks = JSON.parse(row.content); } catch { /* skipped below */ }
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

export const UNATTENDED_LIMIT = 200;

export function unattendedWork(sinceMs: number): UnattendedTurn[] {
  const rows = getReadOnlyDb().prepare(`
    SELECT t.agent_id AS agentId, a.name AS agentName, t.turn_number AS turnNumber,
           t.started_at AS startedAt, t.root_kind AS rootKind, t.kind, p.title AS scheduleTitle,
           m.channel, t.exit_reason AS exitReason
      FROM turns t
      LEFT JOIN agents a ON a.id = t.agent_id
      LEFT JOIN messages m ON m.id = t.source_message_id
      LEFT JOIN work o ON o.id = t.root_id AND t.root_kind = 'occurrence'
      LEFT JOIN work p ON p.id = o.parent_id
     WHERE t.started_at >= datetime(? / 1000, 'unixepoch')
       AND COALESCE(m.channel, '') NOT IN ('dashboard', 'voice')
       AND (t.effectful_calls > 0 OR t.answered = 1)
     ORDER BY t.started_at DESC
     LIMIT ${UNATTENDED_LIMIT}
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
