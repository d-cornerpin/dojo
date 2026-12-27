import { useState, useEffect, useCallback, useRef } from 'react';
import type { CostSummary, WsEvent } from '@dojo/shared';
import * as api from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { formatDate } from '../lib/dates';
import { useGuardedLoad } from '../lib/load-guard';
import { formatMoney, formatUsd } from '../lib/money';
import { PanelHead } from '../components/PanelHead';
import { Button, Cards, LoadFailed, Loading, Note, Row, Select, Tabs, Icon, Saved } from '../components/ui';

type Period = '24h' | '7d' | '30d' | 'all';

interface BudgetData {
  global: { limitUsd: number; spentUsd: number } | null;
  agents: Array<{
    agentId: string;
    agentName: string;
    limitUsd: number;
    period: string;
    spentUsd: number;
  }>;
}

interface AgentOption {
  id: string;
  name: string;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

// ── Spend breakdown rows (.brow shape) ──

const Spend = ({ title, rows }: { title: string; rows: Array<{ label: string; value: number }> }) => {
  if (rows.length === 0) return null;
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <div className="card anim">
      <div className="t-title mb-3">{title}</div>
      {rows.map((r) => (
        <div className="brow" key={r.label}>
          <span className="brow__label">{r.label}</span>
          <span className="brow__val">{formatUsd(r.value)}</span>
          <span className="bar"><i style={{ width: `${r.value > 0 ? Math.max((r.value / max) * 100, 1) : 0}%` }} /></span>
        </div>
      ))}
    </div>
  );
};

// The warning threshold is read through the shared load guard: a failed read is "could not load", never
// the default "5", because Save writes whatever the box shows.
const useWarningThreshold = (path: string) => {
  const load = useGuardedLoad<string>(path, async (p) => {
    const r = await api.request<{ value: string }>(p);
    return r.ok ? { ok: true as const, data: r.data?.value || '5' } : r;
  });
  const [threshold, setThreshold] = useState('');
  useEffect(() => { if (load.status === 'ready' && load.data !== null) setThreshold(load.data); }, [load.status, load.data]);
  return { threshold, setThreshold, failed: load.status === 'failed', retry: load.reload };
};

// ── Provider balance ──

const cents = (v: unknown): number => Math.round(num(v) * 100) / 100;

// The currency the account is held in; a provider that names none counts in US dollars.
const currencyOf = (c: Record<string, unknown>): string => (typeof c.currency === 'string' && c.currency ? c.currency : 'USD');

// One provider's balance row: balance and top-up link, the warning threshold behind its name; hidden when the balance cannot be read.
const BalanceRow = ({ name, balancePath, thresholdPath, addHref, addTitle, detail }: {
  name: string; balancePath: string; thresholdPath: string; addHref: string; addTitle: string;
  detail: (c: Record<string, unknown>) => string;
}) => {
  const [open, setOpen] = useState(false);
  const [credits, setCredits] = useState<Record<string, unknown> | null>(null);
  const { threshold, setThreshold, failed: thresholdFailed, retry: retryThreshold } = useWarningThreshold(thresholdPath);
  const [savingThreshold, setSavingThreshold] = useState(false);
  const [savedThreshold, setSavedThreshold] = useState(false);
  const [thresholdError, setThresholdError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    api.request<Record<string, unknown>>(balancePath)
      .then(res => { if (mounted && res.ok && res.data) setCredits(res.data); })
      .catch(() => { /* silently hide if anything fails */ });
    return () => { mounted = false; };
  }, [balancePath]);

  const handleSaveThreshold = async () => {
    const val = parseFloat(threshold);
    if (isNaN(val) || val < 0) { setThresholdError('Enter 0 or more.'); return; }
    setThresholdError(null);
    setSavingThreshold(true);
    const res = await api.request(thresholdPath, {
      method: 'POST',
      body: JSON.stringify({ threshold: val }),
    });
    setSavingThreshold(false);
    if (!res.ok) {
      setThresholdError(res.error);
      return;
    }
    setSavedThreshold(true);
    setTimeout(() => setSavedThreshold(false), 2000);
  };

  if (!credits) return null;

  const balance = cents(credits.balance);
  const currency = currencyOf(credits);
  // The warning threshold is an amount of US dollars, so it judges no other currency.
  const dollars = currency === 'USD';
  const tone = !dollars ? '' : threshold && balance <= Number(threshold) ? 'text-error-ink' : 'text-good-ink';

  return (
    <Row
      name={`${name} balance`}
      help={dollars ? detail(credits) : `${detail(credits)} · No warning: the threshold counts US dollars only`}
      open={open}
      onToggle={dollars ? () => setOpen((o) => !o) : undefined}
      control={
        <span className="flex items-center gap-3">
          <span className={`t-title ${tone}`}>{formatMoney(balance, currency)}</span>
          <a href={addHref} target="_blank" rel="noopener noreferrer" className="link" data-tip={addTitle}>
            Add <Icon name="external" small />
          </a>
        </span>
      }
    >
      {!dollars ? null : thresholdFailed ? (
        <LoadFailed what="the warning threshold, so it can't be changed" onRetry={retryThreshold} />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="t-desc">Warning threshold</span>
          <input
            type="number"
            step="1"
            min="0"
            value={threshold}
            onChange={(e) => { setThreshold(e.target.value); setThresholdError(null); }}
            placeholder="e.g. 10"
            aria-label="Warning threshold"
          />
          <Button small busy={savingThreshold} onClick={handleSaveThreshold} disabled={savingThreshold || !threshold}>Save</Button>
          {savedThreshold && <Saved />}
          {thresholdError && <span className="t-desc text-error-ink">{thresholdError}</span>}
        </div>
      )}
    </Row>
  );
};

export const OpenRouterBudget = () => (
  <BalanceRow name="OpenRouter" balancePath="/config/openrouter/credits" thresholdPath="/config/openrouter/threshold"
    addHref="https://openrouter.ai/settings/credits" addTitle="Open OpenRouter credits page in a new tab"
    detail={(c) => `Lifetime spend ${formatUsd(cents(c.total_usage))}`} />
);

export const DeepSeekBudget = () => (
  <BalanceRow name="DeepSeek" balancePath="/config/deepseek/balance" thresholdPath="/config/deepseek/threshold"
    addHref="https://platform.deepseek.com/top_up" addTitle="Open DeepSeek top-up page in a new tab"
    detail={(c) => {
      const amount = (v: unknown) => formatMoney(cents(v), currencyOf(c));
      return `Topped up ${amount(c.topped_up_balance)}${cents(c.granted_balance) > 0 ? ` · Granted ${amount(c.granted_balance)}` : ''}`;
    }} />
);

// ── When the model prices were last read ──

const PricesRow = () => {
  const [status, setStatus] = useState<api.LitellmSyncStatus | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await api.getPricingSyncStatus();
    if (result.ok) setStatus(result.data);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setRefreshError(null);
    const result = await api.runPricingSync();
    if (result.ok) setStatus(result.data);
    else setRefreshError(result.error);
    setRefreshing(false);
  };

  const failed = status?.lastStatus === 'failure';
  const when = status?.lastRunAt ? formatDate(status.lastRunAt) : null;
  const last = status?.lastStatus === 'success' && when ? `Updated ${when}`
    : failed && when ? `Failed ${when}${status?.lastError ? ` · ${status.lastError}` : ''}`
    : 'Has not run yet';

  return (
    <Row
      name="Model prices"
      help={last}
      control={
        <span className="flex items-center gap-2">
          {failed && <span className="badge badge--error">Failed</span>}
          <Button small busy={refreshing} onClick={handleRefresh}>Refresh</Button>
        </span>
      }
    >
      {refreshError && <Note kind="error">Refresh failed: {refreshError}</Note>}
    </Row>
  );
};

// ── Prompt cache ──

const CacheRow = ({ share, misses }: NonNullable<CostSummary['cacheShare']>) => {
  const [open, setOpen] = useState(false);
  // The miss reasons in fixed order; only counts above zero get a line.
  const lines = ([
    [misses.pause, 'After a pause of more than 5 minutes: the whole conversation is sent again, so that message costs more'],
    [misses.model, 'After a model change'],
    [misses.other, 'Unknown cause'],
  ] as Array<[number, string]>).filter(([n]) => n > 0);
  return (
    <Row
      name="Cache share"
      control={<span className="t-value ledger__share">{Math.round(share * 100)}%</span>}
      open={open}
      onToggle={lines.length > 0 ? () => setOpen((o) => !o) : undefined}
    >
      {lines.length > 0 && lines.map(([n, why]) => (
        <p className="t-desc" key={why}>{why}: {n} {n === 1 ? 'time' : 'times'}.</p>
      ))}
    </Row>
  );
};

/** What the owner typed as a limit: a number above 0, null for "no limit" (blank or 0), or undefined when unreadable. */
function typedLimit(text: string): number | null | undefined {
  if (text.trim() === '') return null;
  const val = parseFloat(text);
  if (isNaN(val) || val < 0) return undefined;
  return val === 0 ? null : val;
}

// ── Budget Configuration ──

const BudgetConfigTile = ({
  budgets,
  agents,
  onUpdateGlobal,
  onUpdateAgent,
}: {
  budgets: BudgetData;
  agents: AgentOption[];
  onUpdateGlobal: (limitUsd: number | null) => Promise<string | null>;
  onUpdateAgent: (agentId: string, limitUsd: number | null, period: string) => Promise<string | null>;
}) => {
  const [globalLimit, setGlobalLimit] = useState(budgets.global?.limitUsd?.toString() ?? '');
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [savedGlobal, setSavedGlobal] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [agentsOpen, setAgentsOpen] = useState(false);

  const handleSaveGlobal = async () => {
    const val = typedLimit(globalLimit);
    if (val === undefined) {
      setGlobalError('Enter an amount, or leave it blank for no limit.');
      return;
    }
    setGlobalError(null);
    setSavingGlobal(true);
    const err = await onUpdateGlobal(val);
    setSavingGlobal(false);
    if (err !== null) {
      setGlobalError(err);
      return;
    }
    setSavedGlobal(true);
    setTimeout(() => setSavedGlobal(false), 2000);
  };

  const today = budgets.global;

  // Agents not yet given an explicit budget still get a row, so every agent is budgetable here.
  const explicitIds = new Set(budgets.agents.map((a) => a.agentId));
  const rows = [
    ...budgets.agents,
    ...agents.filter((a) => !explicitIds.has(a.id)).map((a) => ({ agentId: a.id, agentName: a.name, limitUsd: 0, period: 'daily', spentUsd: 0 })),
  ];

  return (
    <div className="card card--rows anim">
      {/* The server counts the last 24 hours' spend only against a limit, so with none there is no figure to show. */}
      {today && (
        <Row name="Spent, last 24 hours" control={<span className="t-title">{`${formatUsd(today.spentUsd)} / ${formatUsd(today.limitUsd)}`}</span>}>
          <div className="bar"><i style={{ width: `${Math.max(0, Math.min((today.spentUsd / today.limitUsd) * 100, 100))}%` }} /></div>
        </Row>
      )}
      <Row
        name="Daily budget"
        control={
          <span className="flex flex-wrap items-center gap-2">
            <input
              type="number"
              step="0.01"
              min="0"
              value={globalLimit}
              onChange={(e) => { setGlobalLimit(e.target.value); setGlobalError(null); }}
              placeholder="No limit"
              aria-label="Daily budget"
            />
            <Button small busy={savingGlobal} onClick={handleSaveGlobal}>Save</Button>
            {savedGlobal && <Saved />}
          </span>
        }
      >
        {globalError && <p className="t-desc text-error-ink">{globalError}</p>}
      </Row>
      <Row name="Per agent" open={agentsOpen} onToggle={() => setAgentsOpen((o) => !o)}>
        {rows.length === 0 ? <p className="t-desc">No agents yet.</p> : rows.map((r) => <AgentBudgetRow key={r.agentId} {...r} onSave={onUpdateAgent} />)}
      </Row>
    </div>
  );
};

const AgentBudgetRow = ({
  agentId,
  agentName,
  limitUsd,
  period,
  spentUsd,
  onSave,
}: {
  agentId: string;
  agentName: string;
  limitUsd: number;
  period: string;
  spentUsd: number;
  onSave: (agentId: string, limitUsd: number | null, period: string) => Promise<string | null>;
}) => {
  const [limit, setLimit] = useState(limitUsd > 0 ? limitUsd.toString() : '');
  const [selectedPeriod, setSelectedPeriod] = useState(period);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    const val = typedLimit(limit);
    if (val === undefined) {
      setError('Enter an amount, or leave it blank for no limit.');
      return;
    }
    setError(null);
    setSaving(true);
    const err = await onSave(agentId, val, selectedPeriod);
    setSaving(false);
    if (err !== null) {
      setError(err);
      return;
    }
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <Row
      name={agentName}
      help={limitUsd > 0 ? `${formatUsd(spentUsd)} used` : undefined}
      control={
        <span className="flex flex-wrap items-center gap-2">
          <input
            type="number"
            step="0.01"
            min="0"
            value={limit}
            onChange={(e) => { setLimit(e.target.value); setError(null); }}
            placeholder="No limit"
            aria-label={`${agentName} budget`}
          />
          <Select value={selectedPeriod} aria-label={`${agentName} budget period`} onChange={(e) => setSelectedPeriod(e.target.value)}>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </Select>
          <Button small busy={saving} onClick={handleSave}>Set</Button>
          {saved && <Saved />}
        </span>
      }
    >
      {error && <p className="t-desc text-error-ink">{error}</p>}
    </Row>
  );
};

// ── Main page ──

export const Costs = () => {
  const [period, setPeriod] = useState<Period>('24h');
  // Kept with the period it was read for: under another tab its figures are old.
  const [read, setRead] = useState<{ period: Period; summary: CostSummary } | null>(null);
  const [budgets, setBudgets] = useState<BudgetData | null>(null);
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { subscribe } = useWebSocket();
  const latestLoad = useRef(0);

  const loadData = useCallback(async () => {
    const mine = ++latestLoad.current;
    try {
      const [summaryRes, budgetRes, agentsRes] = await Promise.all([
        api.getCostSummary(period),
        api.getBudgets(),
        api.getAgents(),
      ]);
      if (mine !== latestLoad.current) return;
      if (summaryRes.ok) {
        setRead({ period, summary: summaryRes.data });
        setLoadError(null);
      } else {
        // A failed answer must not leave the old period's figures under the new tab.
        setRead(null);
        setLoadError(summaryRes.error);
      }
      if (budgetRes.ok) {
        const bd = budgetRes.data as Record<string, unknown>;
        const globalRaw = bd.global as Record<string, unknown> | null;
        // The budget's spent figure is the server's own, not the summary's period
        // spend (the two disagree once a tab other than the default is selected).
        const globalSpent = Number.isFinite(Number(globalRaw?.spentUsd)) ? Number(globalRaw?.spentUsd) : 0;
        const agents = (bd.agents ?? []) as Array<Record<string, unknown>>;
        setBudgets({
          global: globalRaw
            ? { limitUsd: globalRaw.limitUsd as number, spentUsd: globalSpent }
            : null,
          agents: agents.map((a) => ({
            agentId: String(a.agentId),
            agentName: typeof a.agentName === 'string' && a.agentName ? a.agentName : String(a.agentId),
            limitUsd: Number(a.limitUsd),
            period: String(a.period),
            spentUsd: Number.isFinite(Number(a.spentUsd)) ? Number(a.spentUsd) : 0,
          })),
        });
      }
      if (agentsRes.ok) setAgents(agentsRes.data.map((a) => ({ id: a.id, name: a.name })));
    } catch (err) {
      console.error('Costs page load failed:', err);
    }
    if (mine === latestLoad.current) setLoading(false);
  }, [period]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // chat:message is the highest-frequency broadcast: gate on the assistant role,
  // the only one carrying billed usage, and coalesce a burst into one trailing timer.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = subscribe('chat:message', (event: WsEvent) => {
      if (event.type !== 'chat:message') return;
      if (event.message.role !== 'assistant') return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; void loadData(); }, 2000);
    });
    return () => { if (timer) clearTimeout(timer); unsub(); };
  }, [subscribe, loadData]);

  if (loading) return <div className="ledger"><PanelHead title="Ledger" /><Loading /></div>;

  const summary = read?.summary;
  const stale = read !== null && read.period !== period;
  const totalSpend = summary?.totalSpend ?? 0;
  const dailyAvg = summary?.dailyAvg ?? 0;

  // Dearest first: the top of each list is the answer to "what costs most".
  const spendRows = <T extends { totalCost: number }>(list: T[] | undefined, label: (item: T) => string) =>
    (list ?? []).map((item) => ({ label: label(item), value: item.totalCost }));
  const dearest = (a: { value: number }, b: { value: number }) => b.value - a.value;
  const modelRows = spendRows(summary?.byModel, (m) => m.modelName || m.modelId || 'Unknown').sort(dearest);
  const agentRows = spendRows(summary?.byAgent, (a) => a.agentName || a.agentId || 'Unknown').sort(dearest);
  const tierRows = spendRows(summary?.byTier, (t) => (t.tier ? t.tier.charAt(0).toUpperCase() + t.tier.slice(1) : t.tier));

  const cacheShare = summary?.cacheShare ?? null;
  const localWork = summary?.localWork ?? null;

  return (
    <div className="ledger" aria-busy={stale}>
      <PanelHead title="Ledger">
        <Tabs value={period} options={(['24h', '7d', '30d', 'all'] as const).map((p) => ({ v: p, l: p === 'all' ? 'All' : p.toUpperCase() }))} onChange={setPeriod} />
      </PanelHead>

      {loadError && <LoadFailed what="the costs" error={loadError} onRetry={() => void loadData()} />}

      <Cards small>
        <div className="card anim">
          <div className="t-label mb-2">Total Spend</div>
          <div className="stat__value">{loadError ? '--' : formatUsd(totalSpend)}</div>
        </div>
        <div className="card anim">
          <div className="t-label mb-2">Daily Average</div>
          <div className="stat__value">{loadError ? '--' : formatUsd(dailyAvg)}</div>
        </div>
        {localWork && (
          <div className="card anim">
            <div className="t-label mb-2">Local work</div>
            <div className="stat__value">{formatUsd(localWork.usd)}</div>
            <div className="stat__sub">{`at ${localWork.priceModelName}'s rate`}</div>
          </div>
        )}
      </Cards>

      {budgets && (
        <BudgetConfigTile
          budgets={budgets}
          agents={agents}
          onUpdateGlobal={async (limitUsd) => {
            const res = await api.setGlobalBudget(limitUsd);
            if (res.ok) loadData();
            return res.ok ? null : res.error;
          }}
          onUpdateAgent={async (agentId, limitUsd, agentPeriod) => {
            const res = await api.setAgentBudget(agentId, limitUsd, agentPeriod);
            if (res.ok) loadData();
            return res.ok ? null : res.error;
          }}
        />
      )}

      {!loadError && modelRows.length + agentRows.length + tierRows.length === 0 ? (
        <div className="empty">Nothing spent yet.</div>
      ) : (
        <Cards small>
          <Spend title="By model" rows={modelRows} />
          <Spend title="By agent" rows={agentRows} />
          <Spend title="By tier" rows={tierRows} />
        </Cards>
      )}

      <div className="card card--rows anim">
        <OpenRouterBudget />
        <DeepSeekBudget />
        {cacheShare && <CacheRow {...cacheShare} />}
        <PricesRow />
      </div>
    </div>
  );
};
