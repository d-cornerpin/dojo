import { useState } from 'react';
import { copyTextToClipboard } from '../lib/clipboard';
import { Button } from './ui';

// The Copy report button copies the full report text the server just handed back, byte-identical
// to the issue body the poster would send, so the owner approves one text and pastes that same
// text. It decides nothing and sends nothing; if the browser refuses the clipboard the text is
// shown in a box ready to select, so a refused copy never leaves the owner with nothing.
export const CopyReportButton = ({ text, quiet }: { text: string; quiet?: boolean }) => {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async (): Promise<void> => {
    setState((await copyTextToClipboard(text)) ? 'copied' : 'failed');
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Button kind={quiet ? 'quiet' : 'main'} small onClick={() => { void copy(); }}>
          Copy report
        </Button>
        {state === 'copied' && <span className="t-desc text-good-ink">Copied</span>}
        {state === 'failed' && <span className="t-desc text-error-ink">Your browser would not copy it. Select the text below and copy it yourself.</span>}
      </div>
      {state === 'failed' && (
        <textarea
          readOnly rows={6} value={text} className="w-full t-desc"
          onFocus={e => e.currentTarget.select()}
        />
      )}
    </div>
  );
};
