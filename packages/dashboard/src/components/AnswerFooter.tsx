import type { ToolTurnCall } from '../lib/tool-display';

export interface AnswerFooterProps {
  msg: { id: string; content: string };
  isNewest: boolean;
  working: boolean;
  wordyMode: boolean;
  calls: ToolTurnCall[];
  threadIds: string[];
  onPick: (sentence: string) => void;
}

// The one slot under an answer. It renders nothing yet: what fills it (a line, a
// link, a choice) is a later item's job. The props are the contract those items
// build on, so the Chat page already passes the real ones.
export function AnswerFooter(_props: AnswerFooterProps) {
  return null;
}