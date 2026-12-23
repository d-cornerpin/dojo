import { useEffect, useState } from 'react';
import * as api from '../../lib/api';
import { Note, SwitchRow } from '../ui';

type Looks = { count: number; inputTokens: number; outputTokens: number; costUsd: number };

const tokensRead = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} million` : n.toLocaleString('en-US'));

export const LooksSettings = () => {
  const [enabled, setEnabled] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [data, setData] = useState<Looks | null>(null);
  const load = async (): Promise<void> => {
    const raised = await api.getRaised();
    // An answer that is not what this card reads is a failed load, never a quiet card.
    if (raised.ok && raised.data.looks) { setEnabled(raised.data.on); setData(raised.data.looks); setFailed(false); } else setFailed(true);
  };
  useEffect(() => { void load(); }, []);
  const toggle = async (on: boolean): Promise<void> => {
    const saved = await api.setSetting('initiative', on ? 'on' : '');
    setSaveError(saved.ok ? '' : saved.error);
    await load();
  };
  return (
    <div className="card space-y-4">
      <div>
        <div className="t-title mb-1.5">Your agent acts on its own</div>
        <div className="t-desc mb-3.5">Off: your agent starts nothing on its own. On: it keeps promises when it said it would, and looks over what changed (mail, messages, calendar, tasks, its memory) while you are active, at most every 45 minutes. Either way, it still texts or calls you when someone else&apos;s conversation needs you. Each check is a short, paid turn of its model.</div>
      </div>
      <SwitchRow name="On" on={enabled} disabled={!data} onChange={(on) => { void toggle(on); }} />
      {saveError && <Note kind="error" className="mb-3">{saveError}</Note>}
      {failed ? (
        <Note kind="error" className="mb-3">Could not load this right now.</Note>
      ) : data && (
        <p className="t-desc mt-1.5">{`Last 7 days: ${data.count} looks and follow-ups, ${tokensRead(data.inputTokens)} tokens read, $${data.costUsd.toFixed(2)}.`}</p>
      )}
    </div>
  );
};
