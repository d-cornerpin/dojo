// Watcher Cards: Gmail / Outlook / Teams watcher health, refreshed every 30s.

import { useEffect, useState } from 'react';
import * as api from '../lib/api';
import { parseUtc } from '../lib/dates';
import { Note } from './ui';

const REFRESH_INTERVAL_MS = 30_000;

function relativeTime(iso: string | null): string {
  if (!iso) return 'never';
  const ts = parseUtc(iso)?.getTime() ?? NaN;
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

type PillVariant = 'badge--good' | 'badge--error' | 'badge--warn';

function statusInfo(status: api.WatcherStatusDto): { variant: PillVariant; label: string } {
  if (!status.enabled) return { variant: 'badge--warn', label: 'Off' };
  if (!status.connected) return { variant: 'badge--error', label: 'Not connected' };
  if (!status.running) return { variant: 'badge--error', label: 'Stopped' };
  if (status.consecutiveFailures >= 3) return { variant: 'badge--error', label: 'Failing' };
  if (status.lastPollOk === false) return { variant: 'badge--warn', label: 'Last check failed' };
  if (status.lastPollOk === true) return { variant: 'badge--good', label: 'Healthy' };
  return { variant: 'badge--warn', label: 'Starting' };
}

const WatcherCard = ({ status, label, ci }: { status: api.WatcherStatusDto; label: string; ci: number }) => {
  const info = statusInfo(status);
  const intervalMin = Math.round(status.pollIntervalMs / 60000);
  const intervalSec = Math.round(status.pollIntervalMs / 1000);
  const intervalLabel = intervalMin >= 1 ? `${intervalMin}m` : `${intervalSec}s`;
  const notifValue = status.lastNotifiedAt
    ? `${status.totalNotifications} · last ${relativeTime(status.lastNotifiedAt)}`
    : String(status.totalNotifications);

  return (
    <article className="card anim" style={{ ['--ci' as string]: `${ci}ms` }}>
      <div className="tech__head">
        <div className="t-title">{label}</div>
        <span className={`badge ${info.variant}`}>{info.label}</span>
      </div>
      <div className="rows">
        <div>
          <span className="k">Last checked</span>
          <span className="v">{relativeTime(status.lastPollAt)} {'·'} every {intervalLabel}</span>
        </div>
        <div>
          <span className="k">Notifications</span>
          <span className="v">{notifValue}</span>
        </div>
      </div>

      {status.lastPollError && (
        <div className="rows" style={{ marginTop: 10 }}>
          <div>
            <span className="k shrink-0" style={{ color: 'var(--error-ink)' }}>Last error</span>
            <span className="v" style={{ color: 'var(--error-ink)' }}>{status.lastPollError}</span>
          </div>
        </div>
      )}

      {status.recentNotifications.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary className="link" style={{ cursor: 'pointer' }}>
            Recent {status.recentNotifications.length} notification{status.recentNotifications.length === 1 ? '' : 's'}
          </summary>
          <div className="rows" style={{ marginTop: 8 }}>
            {status.recentNotifications.map((n, i) => (
              <div key={i}>
                <span className="k break-all">{relativeTime(n.at)} {'·'} {n.from}</span>
                <span className="v">{n.subject}</span>
              </div>
            ))}
          </div>
        </details>
      )}
    </article>
  );
};

export const WatcherCards = () => {
  const [data, setData] = useState<api.WatchersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastGoodAtMs, setLastGoodAt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const r = await api.getWatcherStatus();
      if (cancelled) return;
      if (r.ok) {
        setData(r.data);
        setError(null);
        setLastGoodAt(Date.now());
      } else {
        setError(r.error);
      }
    };
    load();
    const t = setInterval(load, REFRESH_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, []);

  // Hide entirely if nothing is enabled: showing this section only when an
  // integration is in play keeps the Health page tidy for other users.
  if (!data) {
    return error ? (
      <section className="group">
        <div className="group__head"><div><div className="t-title">Mail and Teams checks</div></div></div>
        <Note kind="error" className="mb-3">Could not load watcher status: {error}</Note>
      </section>
    ) : null;
  }
  const anyEnabled = data.gmail.enabled || data.outlook.enabled || data.teams.enabled;
  if (!anyEnabled) return null;

  return (
    <section className="group">
      <div className="group__head">
        <div><div className="t-title">Mail and Teams checks</div></div>
      </div>
      {/* Failed refresh: keep the cards, but label them stale; unlabeled
          silence reads as "still Healthy" while the box is unreachable. */}
      {error && (
        <Note kind="warn" className="mb-3">
          Could not refresh watcher status (showing the last answer from{' '}
          {relativeTime(new Date(lastGoodAtMs).toISOString())}): {error}
        </Note>
      )}
      <div className="cards" style={{ marginTop: 14 }}>
        {data.gmail.enabled && <WatcherCard status={data.gmail} label="Gmail" ci={120} />}
        {data.outlook.enabled && <WatcherCard status={data.outlook} label="Outlook" ci={150} />}
        {data.teams.enabled && <WatcherCard status={data.teams} label="Teams" ci={180} />}
      </div>
    </section>
  );
};
