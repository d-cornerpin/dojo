// Watcher rows: Gmail / Outlook / Teams watcher health, refreshed every 30s.

import { useEffect, useState } from 'react';
import * as api from '../lib/api';
import { parseUtc } from '../lib/dates';
import { LoadFailed, Note, Row } from './ui';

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

const WatcherRow = ({ status, label }: { status: api.WatcherStatusDto; label: string }) => {
  // A row with an error stands open until it is closed by hand.
  const [picked, setOpen] = useState<boolean | null>(null);
  const open = picked ?? !!status.lastPollError;
  const info = statusInfo(status);
  const intervalMin = Math.round(status.pollIntervalMs / 60000);
  const intervalSec = Math.round(status.pollIntervalMs / 1000);
  const intervalLabel = intervalMin >= 1 ? `${intervalMin}m` : `${intervalSec}s`;
  const count = `${status.totalNotifications} notification${status.totalNotifications === 1 ? '' : 's'}`;
  const last = status.lastNotifiedAt ? `, last ${relativeTime(status.lastNotifiedAt)}` : '';
  const more = !!status.lastPollError || status.recentNotifications.length > 0;

  return (
    <Row
      name={label}
      help={`Checked ${relativeTime(status.lastPollAt)}, every ${intervalLabel} · ${count}${last}`}
      control={<span className={`badge ${info.variant}`}>{info.label}</span>}
      open={open}
      onToggle={more ? () => setOpen(!open) : undefined}
    >
      {more && (
        <>
          {status.lastPollError && <Note kind="error">{status.lastPollError}</Note>}
          {status.recentNotifications.map((n, i) => (
            <div key={i} className="break-words">
              <div className="t-body">{n.subject}</div>
              <div className="t-desc">{n.from} · {relativeTime(n.at)}</div>
            </div>
          ))}
        </>
      )}
    </Row>
  );
};

export const WatcherCards = ({ onFailed }: { onFailed?: (failed: boolean) => void }) => {
  const [data, setData] = useState<api.WatchersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastGoodAtMs, setLastGoodAt] = useState(0);
  const [attempt, setAttempt] = useState(0);   // Retry reads at once and restarts the clock

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const r = await api.getWatcherStatus();
      if (cancelled) return;
      onFailed?.(!r.ok);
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
  }, [attempt, onFailed]);

  // Hide entirely if nothing is enabled: showing this section only when an
  // integration is in play keeps the Health page tidy for other users.
  if (!data) {
    return error ? (
      <section>
        <div className="t-label mb-2">Mail and Teams checks</div>
        <LoadFailed what="watcher status" error={error} onRetry={() => setAttempt((n) => n + 1)} />
      </section>
    ) : null;
  }
  const anyEnabled = data.gmail.enabled || data.outlook.enabled || data.teams.enabled;
  if (!anyEnabled) return null;

  return (
    <section>
      <div className="t-label mb-2">Mail and Teams checks</div>
      {/* Failed refresh: keep the rows, but label them stale; unlabeled
          silence reads as "still Healthy" while the box is unreachable. */}
      {error && (
        <Note kind="warn" className="mb-3">
          Could not refresh watcher status (showing the last answer from{' '}
          {relativeTime(new Date(lastGoodAtMs).toISOString())}): {error}
        </Note>
      )}
      <div className="card card--rows anim">
        {data.gmail.enabled && <WatcherRow status={data.gmail} label="Gmail" />}
        {data.outlook.enabled && <WatcherRow status={data.outlook} label="Outlook" />}
        {data.teams.enabled && <WatcherRow status={data.teams} label="Teams" />}
      </div>
    </section>
  );
};
