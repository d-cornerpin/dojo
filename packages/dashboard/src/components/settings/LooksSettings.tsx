import { useEffect, useState } from 'react';
import * as api from '../../lib/api';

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
    <div className="tile space-y-4">
      <div>
        <div className="scard__title">Your agent acts on its own</div>
        <div className="scard__desc">Off: your agent starts nothing on its own. On: it keeps promises when it said it would, and looks over what changed (mail, messages, calendar, tasks, its memory) while you are active, at most every 45 minutes. Either way, it still texts or calls you when someone else&apos;s conversation needs you. Each check is a short, paid turn of its model.</div>
      </div>
      <div className="srow justify-between">
        <label htmlFor="initiative-on" className="text-sm">On</label>
        <input id="initiative-on" type="checkbox" checked={enabled} disabled={!data} onChange={(e) => { void toggle(e.target.checked); }} />
      </div>
      {saveError && <p role="alert" className="note--bad">{saveError}</p>}
      {failed ? (
        <p className="note--bad">Could not load this right now.</p>
      ) : data && (
        <p className="fhelp">{`Last 7 days: ${data.count} looks and follow-ups, ${tokensRead(data.inputTokens)} tokens read, $${data.costUsd.toFixed(2)}.`}</p>
      )}
    </div>
  );
};
