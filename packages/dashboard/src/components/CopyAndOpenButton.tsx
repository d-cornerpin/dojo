import { useState } from 'react';
import { copyTextToClipboard } from '../lib/clipboard';
import { Button } from './ui';

// A report too long for the link: ONE click copies it and opens GitHub, then one paste finishes the job.
// Both happen inside the same click (the copy starts first, the page opens without waiting for it) so the
// browser allows the new tab. If the copy is refused the page still opens and the text is shown to select.
export const CopyAndOpenButton = ({ text, url }: { text: string; url: string }) => {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const go = async (): Promise<void> => {
    const copying = copyTextToClipboard(text);
    window.open(url, '_blank', 'noopener,noreferrer');
    setState((await copying) ? 'copied' : 'failed');
  };
  return (
    <div className="space-y-2">
      <Button kind="main" small onClick={() => { void go(); }}>
        Copy the report and open GitHub
      </Button>
      {state === 'copied' && <p className="t-desc text-good-ink">The report is copied. Paste it into the new issue.</p>}
      {state === 'failed' && (
        <>
          <p className="t-desc text-error-ink">Your browser would not copy it. Select the text below and copy it yourself.</p>
          <textarea readOnly rows={6} value={text} className="w-full t-desc" onFocus={e => e.currentTarget.select()} />
        </>
      )}
    </div>
  );
};
