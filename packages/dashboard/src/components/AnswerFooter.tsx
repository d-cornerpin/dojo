import { useNavigate } from 'react-router-dom';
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

// The one slot under an answer: a plain "Based on:" line naming the turn's lookups, hidden in wordy
// mode; a small link opening Agent Threads when the server lists helper threads behind the answer.
export function AnswerFooter({ wordyMode, calls, threadIds }: AnswerFooterProps) {
  const navigate = useNavigate();
  const line = wordyMode ? null : basedOnLine(calls);
  return (
    <>
      {line && <div className="text-tertiary text-[10px] font-mono mt-1 ml-1">{line}</div>}
      {threadIds.length > 0 && (
        <button type="button" className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-ui/[0.05] text-tertiary text-[10px] font-mono mt-1 ml-1" onClick={() => navigate('/interagent?thread=' + threadIds[0])}>
          Helpers' own words
        </button>
      )}
    </>
  );
}