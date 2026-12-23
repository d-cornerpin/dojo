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
        <div className="scard__desc">Off: your agent starts nothing on its own, no looks and no coming back by itself for a promise; it still texts or calls you when someone else&apos;s conversation needs you. On: it acts by itself, coming back to what it promised at the time it set, and every 45 minutes at most while you are active looking over what changed (mail, messages, your calendar, tasks and its memory) and what that brings back from earlier. Reaching you when someone else&apos;s conversation needs you does not depend on the switch, on or off. Each look is a short turn of your agent&apos;s model; what looks and follow-ups cost shows below.</div>
      </div>
      <div className="flex items-center justify-between">
        <label htmlFor="initiative-on" className="text-sm text-ui/70">On</label>
        <input id="initiative-on" type="checkbox" checked={enabled} disabled={!data} onChange={(e) => { void toggle(e.target.checked); }} />
      </div>
      {saveError && <p role="alert" className="text-xs text-cp-coral">{saveError}</p>}
      {failed ? (
        <p className="text-xs text-cp-coral">Could not load this right now.</p>
      ) : data && (
        <p className="text-xs text-ui/25">{`Last 7 days: ${data.count} looks and follow-ups, ${tokensRead(data.inputTokens)} tokens read, $${data.costUsd.toFixed(2)}.`}</p>
      )}
    </div>
  );
};
