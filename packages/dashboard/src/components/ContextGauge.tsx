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
    <button
      type="button"
      className="dojo3-gauge absolute z-[8] top-[46px] left-[var(--dojo3-wordmark-left)] text-left"
      data-tip={revealed ? undefined : sentence}
      aria-label={sentence}
      aria-expanded={revealed}
      onClick={() => setRevealed((v) => !v)}
    >
      <span className="flex items-center gap-1.5">
        <span className="relative h-1 w-16 bg-tint round overflow-hidden">
          <span className="block h-full bg-good-ink transition-all" style={{ width: `${percent}%` }} />
          <span className="absolute top-0 h-full w-px bg-ink-4" style={{ left: `${SUMMARISE_AT}%` }} />
        </span>
        <span className="t-desc text-ink-3">{percent}%</span>
      </span>
      {revealed && <span className="mt-1 block max-w-[240px] t-desc text-ink-3">{sentence}</span>}
    </button>
  );
}
