import type { ToolTurnCall } from '../lib/tool-display';
import { basedOnLine } from '../lib/tool-display';

export interface AnswerFooterProps {
  msg: { id: string; content: string };
  isNewest: boolean;
  working: boolean;
  wordyMode: boolean;
  calls: ToolTurnCall[];
  threadIds: string[];
  onPick: (sentence: string) => void;
}

// The one slot under an answer: a plain "Based on:" line naming the turn's lookups, drawn from
// the engine's own tool records (never stored) and hidden in wordy mode, which shows everything raw.
export function AnswerFooter({ wordyMode, calls }: AnswerFooterProps) {
  const line = wordyMode ? null : basedOnLine(calls);
  return (
    <>
      {line && <div className="text-tertiary text-[10px] font-mono mt-1 ml-1">{line}</div>}
    </>
  );
}