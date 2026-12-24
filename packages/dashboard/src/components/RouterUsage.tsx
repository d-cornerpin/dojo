import { useState, useEffect } from 'react';
import * as api from '../lib/api';
import { METHOD_WORDS } from './RouterTest';
import { Tabs, LoadFailed, Loading } from './ui';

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
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api.getRouterStats(period).then((res) => {
      if (!active) return;
      if (res.ok) setStats(res.data);
      setError(res.ok ? null : res.error);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [period, attempt]);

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
      <span className="brow__label" data-tip={label}>{label}</span>
      <span className="bar">
        <i className="is-dim" style={{ width: `${Math.max((value / top) * 100, 1)}%` }} />
      </span>
      <span className="brow__val">{value.toLocaleString()}</span>
    </div>
  );

  return (
    <div className="card">
      <h3 className="t-title mb-1.5">Tier usage</h3>
      <div className="mb-3"><Tabs value={period} options={PERIODS.map((p) => ({ v: p, l: p === 'all' ? 'All' : p.toUpperCase() }))} onChange={setPeriod} /></div>

      {loading ? (
        <Loading />
      ) : error ? (
        <LoadFailed what="tier usage" error={error} onRetry={() => setAttempt((n) => n + 1)} />
      ) : !autoRouterEnabled && total === 0 ? (
        <p className="t-desc mt-1.5">No agent uses Auto yet. Set an agent's model to Auto to start.</p>
      ) : total === 0 ? (
        <p className="t-desc mt-1.5">No picks in this period yet.</p>
      ) : (
        <>
          {TIER_ORDER.map((id) => bar(TIER_LABEL[id], counts[id] ?? 0, max))}

          {methodKeys.length > 0 && (
            <div className="mt-4">
              <div className="t-label mb-1.5">How tiers were chosen</div>
              {methodKeys.map((k) => bar(k, methodCounts[k], methodMax))}
            </div>
          )}

          <p className="t-desc mt-1.5">
            {total.toLocaleString()} pick{total === 1 ? '' : 's'}
            {stats && stats.fallbackRate > 0 ? ` · ${Math.round(stats.fallbackRate * 100)}% used another tier` : ''}
          </p>
        </>
      )}
    </div>
  );
};
