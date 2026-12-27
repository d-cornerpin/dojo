import { useEffect, useRef, useState } from 'react';
import * as api from '../../lib/api';
import { LoadFailed, Note, Row, Switch, useFold } from '../ui';
import { useSave } from './SettingRow';

type Looks = { count: number; inputTokens: number; outputTokens: number; costUsd: number };

const tokensRead = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} million` : n.toLocaleString('en-US'));

export const LooksSettings = () => {
  const [enabled, setEnabled] = useState(false);
  const [failed, setFailed] = useState(false);
  const { error, refusals, save } = useSave();
  const [data, setData] = useState<Looks | null>(null);
  const { fold } = useFold(failed || error !== null, refusals);
  const latest = useRef(0);
  const load = async (): Promise<void> => {
    const mine = ++latest.current;
    const raised = await api.getRaised();
    if (mine !== latest.current) return;
    // An answer that is not what this row reads is a failed load, never a quiet row.
    if (raised.ok && raised.data.looks) { setEnabled(raised.data.on); setData(raised.data.looks); setFailed(false); } else setFailed(true);
  };
  useEffect(() => { void load(); }, []);
  const toggle = async (on: boolean): Promise<void> => {
    if (await save(() => api.setSetting('initiative', on ? 'on' : ''))) setEnabled(on);
    await load();
  };
  return (
    <Row name="Acts on its own" {...fold} control={<>
      {data && <span className="t-desc">{`$${data.costUsd.toFixed(2)} this week`}</span>}
      <Switch label="Acts on its own" on={enabled} disabled={!data} onChange={(on) => { void toggle(on); }} />
    </>}>
      {error && <Note kind="error">{error}</Note>}
      {failed ? <LoadFailed what="this right now" onRetry={() => { void load(); }} /> : <>
        <p className="t-desc">On: your agent keeps promises when it said it would, and looks over what changed (mail, messages, calendar, tasks, its memory) at most every 45 minutes, less often while you are away. Each look is a short turn on your agent&apos;s own model: a paid model charges for it, a free local one does not.</p>
        <p className="t-desc">Off: it starts nothing on its own. Either way, it still texts or calls you when someone else&apos;s conversation needs you.</p>
        {data && <p className="t-desc">{`Last 7 days: ${data.count === 1 ? '1 look or follow-up' : `${data.count} looks and follow-ups`}, ${tokensRead(data.inputTokens)} tokens read.`}</p>}
      </>}
    </Row>
  );
};
