import { classifyMessageForDisplay } from '@dojo/shared';
import type { ToolTurnCall } from './tool-display';
import { parseMessageContent, isBackgroundTurnRow } from './message-content';

interface TurnRow {
  id: string;
  role: string;
  content: string;
  displayKind?: string | null;
  conversationId?: string | null;
  source?: string | null;
  origin?: unknown;
}

const shownInRegularMode = (row: TurnRow): boolean =>
  classifyMessageForDisplay(row as never).tier === 'user-visible';

export function turnEnds(
  messages: TurnRow[],
  resultById: Map<string, { isError: boolean }>,
): Map<string, ToolTurnCall[]> {
  const ends = new Map<string, ToolTurnCall[]>();
  let calls: ToolTurnCall[] = [];
  let endRow: TurnRow | null = null;
  const closeRun = () => {
    if (endRow) ends.set(endRow.id, calls);
    calls = [];
    endRow = null;
  };
  for (const row of messages) {
    if (row.role === 'user' && shownInRegularMode(row)) closeRun();
    if (row.role !== 'assistant' || isBackgroundTurnRow(row)) continue;
    const { text, blocks } = parseMessageContent(row.content);
    for (const block of blocks ?? []) {
      if (block.type !== 'tool_use') continue;
      const result = block.id ? resultById.get(block.id) : undefined;
      if (!result?.isError) calls.push({ name: block.name ?? '', input: block.input });
    }
    if (text.trim() && row.displayKind !== 'working-note' && shownInRegularMode(row)) endRow = row;
  }
  closeRun();
  return ends;
}