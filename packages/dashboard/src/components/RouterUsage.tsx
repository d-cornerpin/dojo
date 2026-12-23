import { useState, useEffect } from 'react';
import * as api from '../lib/api';
import { METHOD_WORDS } from './RouterTest';

// Tier-usage chart for the Router settings tab. Data comes from GET /api/router/stats, which aggregates router_log (one row
// per auto-router decision) by tier.

type Period = '24h' | '7d' | '30d' | 'all';
const PERIODS: Period[] = ['24h', '7d', '30d', 'all'];

// Logical order light -> standard -> heavy.
const TIER_ORDER = ['light', 'standard', 'heavy'] as const;
const TIER_LABEL: Record<string, string> = { light: 'Light', standard: 'Standard', heavy: 'Heavy' };

interface RouterStats {
  totalDecisions: number;
  fallbackRate: number;
  byTier: Array<{ tierId: string; count: number }>;
  byMethod: Array<{ method: string; count: number }>;
  autoRouterEnabled: boolean;
}

export const RouterUsage = () => {
  const [period, setPeriod] = useState<Period>('7d');
  const [stats, setStats] = useState<RouterStats | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api.getRouterStats(period).then((res) => {
      if (!active) return;
      if (res.ok) setStats(res.data);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [period]);

  const counts: Record<string, number> = {};
  for (const t of stats?.byTier ?? []) counts[t.tierId] = t.count;
  const total = TIER_ORDER.reduce((sum, id) => sum + (counts[id] ?? 0), 0);
  const max = Math.max(...TIER_ORDER.map((id) => counts[id] ?? 0), 1);

  // Two server methods share one plain word, so their counts add up.
  const methodCounts: Record<string, number> = {};
  for (const m of stats?.byMethod ?? []) {
    const word = METHOD_WORDS[m.method] ?? 'Older picks';
    methodCounts[word] = (methodCounts[word] ?? 0) + m.count;
  }
  const methodKeys = Object.keys(methodCounts).filter((k) => methodCounts[k] > 0);
  const methodMax = Math.max(...methodKeys.map((k) => methodCounts[k]), 1);

  const autoRouterEnabled = stats?.autoRouterEnabled ?? false;

  const bar = (label: string, value: number, top: number) => (
    <div className="brow" key={label}>
      <span className="brow__label" title={label}>{label}</span>
      <span className="bar">
        <i className="is-dim" style={{ width: `${Math.max((value / top) * 100, 1)}%` }} />
      </span>
      <span className="brow__val">{value.toLocaleString()}</span>
    </div>
  );

  return (
    <div className="tile">
      <h3 className="scard__title">Tier usage</h3>
      <div className="tabs mb-3" role="tablist">
        {PERIODS.map((p) => (
          <button
            key={p}
            type="button"
            role="tab"
            aria-selected={period === p}
            className={`tab${period === p ? ' is-active' : ''}`}
            onClick={() => setPeriod(p)}
          >
            {p === 'all' ? 'All' : p.toUpperCase()}
          </button>
        ))}
      </div>

      {loading ? (
        <p className="fhelp">Loading...</p>
      ) : !autoRouterEnabled && total === 0 ? (
        <p className="fhelp">No agent uses Auto yet. Set an agent's model to Auto to start.</p>
      ) : total === 0 ? (
        <p className="fhelp">No picks in this period yet.</p>
      ) : (
        <>
          {TIER_ORDER.map((id) => bar(TIER_LABEL[id], counts[id] ?? 0, max))}

          {methodKeys.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div className="flabel">How tiers were chosen</div>
              {methodKeys.map((k) => bar(k, methodCounts[k], methodMax))}
            </div>
          )}

          <p className="fhelp">
            {total.toLocaleString()} pick{total === 1 ? '' : 's'}
            {stats && stats.fallbackRate > 0 ? ` · ${Math.round(stats.fallbackRate * 100)}% used another tier` : ''}
          </p>
        </>
      )}
    </div>
  );
};
