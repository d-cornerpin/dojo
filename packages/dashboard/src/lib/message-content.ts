// The one place that reads a stored message's text and tool blocks: every reader above it imports from here.
import { contentBlocksOf } from '@dojo/shared';

export interface ContentBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string;
  is_error?: boolean;
}

export function parseMessageContent(raw: string): { text: string; blocks?: ContentBlock[] } {
  const blocks = contentBlocksOf(raw) as ContentBlock[] | null;
  if (!blocks) return { text: raw };
  return { text: blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n\n'), blocks };
}

// A row served a background run (conversationId null or empty) rather than a human conversation.
export const isBackgroundTurnRow = (row: { conversationId?: string | null }): boolean => {
  const cid = row.conversationId;
  if (cid === undefined) return false;     // no signal → show (safety for live user turns)
  if (cid === null || cid === '') return true;
  return false;                            // a real conversation → show
};
