import { useEffect, useState } from 'react';
import { getAgent } from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { CONTEXT_THRESHOLD } from '@dojo/shared';

const SUMMARISE_AT = Math.round(CONTEXT_THRESHOLD * 100);

// A slim meter of how full this agent's window is; it shows only the gate's kept measure.
export function ContextGauge({ agentId }: { agentId: string }) {
  const { subscribe, reconnectCount } = useWebSocket();
  const [percent, setPercent] = useState<number | null>(null);
  const [revealed, setRevealed] = useState(false);

  // A new agent starts blank: the old number must not show while its read runs.
  useEffect(() => { setPercent(null); }, [agentId]);
  useEffect(() => {
    // A reconnect drops frames, so the measure is re-read; the flag drops a late answer for another agent.
    let current = true;
    getAgent(agentId).then((res) => {
      if (current && res.ok) setPercent(res.data.windowPercent ?? null);
    });
    return () => { current = false; };
  }, [agentId, reconnectCount]);

  useEffect(() => subscribe('agent:window', (e) => {
    if (e.type === 'agent:window' && e.agentId === agentId) setPercent(e.percent);
  }), [subscribe, agentId]);

  if (percent === null) return null;
  const sentence = `${percent}% of this model's window is in use. Older conversation is summarised when it reaches about ${SUMMARISE_AT}%.`;
  return (
    <div
      className="absolute z-[8] top-[46px] left-[max(calc(4%+8px),calc(50%-372px))] max-md:left-[18px]"
      title={sentence}
      aria-label={sentence}
      onClick={() => setRevealed((v) => !v)}
    >
      <div className="flex items-center gap-1.5">
        <div className="relative h-1 w-16 bg-ui/[0.06] rounded-full overflow-hidden">
          <div className="h-full bg-cp-teal transition-all" style={{ width: `${percent}%` }} />
          <div className="absolute top-0 h-full w-px bg-ui/40" style={{ left: `${SUMMARISE_AT}%` }} />
        </div>
        <span className="text-[10px] text-ui/40">{percent}%</span>
      </div>
      {revealed && <div className="mt-1 max-w-[240px] text-[10px] text-ui/40">{sentence}</div>}
    </div>
  );
}
