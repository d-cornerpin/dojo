import { useEffect, useState } from 'react';
import * as api from '../../lib/api';

type Raised = { atMs: number; channel: string; topic: string | null; why: string | null; sent: boolean; tool: string | null; reply: string | null };
type Looks = { count: number; inputTokens: number; outputTokens: number; costUsd: number };

const tokensRead = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} million` : n.toLocaleString('en-US'));

export const LooksSettings = () => {
  const [enabled, setEnabled] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [data, setData] = useState<{ raised: Raised[]; looks: Looks } | null>(null);
  const load = async (): Promise<void> => {
    const raised = await api.getRaised();
    // An answer that is not what this card reads is a failed load, never an empty list.
    if (raised.ok && Array.isArray(raised.data.raised) && raised.data.looks) { setEnabled(raised.data.on); setData(raised.data); setFailed(false); } else { setData(null); setFailed(true); }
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
        <div className="scard__desc">Off: your agent starts nothing on its own, no looks and no coming back by itself for a promise; it still texts or calls you when someone else&apos;s conversation needs you. On: it reaches you where it judges best among the channels you have set up, comes back by itself to what it promised at the time it set, and every 45 minutes at most while you are active looks over what changed (mail, messages, your calendar, tasks and its memory) and what that brings back from earlier. Each look is a short turn of your agent&apos;s model; what looks and follow-ups cost shows below.</div>
      </div>
      <div className="flex items-center justify-between">
        <label htmlFor="initiative-on" className="text-sm text-ui/70">On</label>
        <input id="initiative-on" type="checkbox" checked={enabled} disabled={!data && !failed} onChange={(e) => { void toggle(e.target.checked); }} />
      </div>
      {saveError && <p role="alert" className="text-xs text-cp-coral">{saveError}</p>}
      {failed ? (
        <p className="text-xs text-cp-coral">Could not load this right now.</p>
      ) : data && (
        <>
          <div className="text-sm text-ui/70">What your agent brought you</div>
          {data.raised.length === 0 ? (
            <p className="text-xs text-ui/25">Nothing yet.</p>
          ) : (
            <div className="space-y-2">
              {data.raised.map((r, i) => (
                <div key={i} className="glass-nested rounded-xl px-3 py-2 space-y-1 text-xs text-ui/70">
                  <div>{`${new Date(r.atMs).toLocaleString()} · ${r.channel}`}</div>
                  <div>{r.topic ?? `sent with ${r.tool}, no reason recorded`}</div>
                  {r.why && <div>{`Why: ${r.why}`}</div>}
                  {!r.sent && <div>Recorded, not sent.</div>}
                  {r.reply && <div>{`You wrote: "${r.reply}"`}</div>}
                </div>
              ))}
            </div>
          )}
          <p className="text-xs text-ui/25">{`Last 7 days: ${data.looks.count} looks and follow-ups, ${tokensRead(data.looks.inputTokens)} tokens read, $${data.looks.costUsd.toFixed(2)}.`}</p>
        </>
      )}
    </div>
  );
};