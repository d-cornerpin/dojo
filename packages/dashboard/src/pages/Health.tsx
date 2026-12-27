import { useState, useEffect, useCallback } from 'react';
import { useDraft } from '../hooks/useDraft';
import { useGuardedLoad, useRequestGuard, type GuardedLoad } from '../lib/load-guard';
import type { HealthData, LogEntry } from '@dojo/shared';
import type { LogEntryEvent, WsEvent } from '@dojo/shared';
import { toolDocsShortfall } from '@dojo/shared';
import * as api from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { formatDate, formatRelative } from '../lib/dates';
import { ProviderHealth } from '../components/ProviderHealth';
import { HealerVitals } from '../components/HealerVitals';
import { WatcherCards } from '../components/WatcherCards';
import { copyTextToClipboard } from '../lib/clipboard';
import { PanelHead } from '../components/PanelHead';
import { Button, FoldCard, LoadFailed, Loading, Note, Row, Select, When } from '../components/ui';

// There is no server-push health feed, so a mount-time snapshot would go stale; we poll on this cadence.

const HEALTH_POLL_INTERVAL_MS = 20_000;

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

const formatUptime = (seconds: number): string => {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
};

const levelPill: Record<string, string> = {
  debug: '',
  info: 'badge--good',
  warn: 'badge--warn',
  error: 'badge--error',
};

interface ProviderStatus {
  id: string;
  name: string;
  type: string;
  healthy: boolean;
  lastSuccess: string | null;
  errorCount: number;
}

// Both interfaces below are the wire's own shape, named as the wire names it:
// a type that guesses at fields stops describing anything.
interface WatchdogStatus {
  running: boolean;
  lastHeartbeat: string | null;
  lastAlert: { message: string; at: string } | null;
}

interface IMBridgeStatus {
  enabled: boolean;
  connected: boolean;
  ownerAddress?: string | null;
}

type TunnelCardStatus = { enabled: boolean; mode: string; status: string; url: string | null; startedAt: number | null };

const RemoteAccessRow = ({ tunnel }: { tunnel: TunnelCardStatus | null }) => {
  const [copied, setCopied] = useState(false);

  if (!tunnel || !tunnel.enabled) return null;

  const isActive = tunnel.status === 'active';
  const isStarting = tunnel.status === 'starting';
  const uptime = tunnel.startedAt ? Math.floor((Date.now() - tunnel.startedAt) / 60000) : 0;
  const statusLabel = isActive ? 'Active' : isStarting ? 'Starting' : 'Inactive';
  const pillClass = isActive ? 'badge badge--good' : isStarting ? 'badge badge--warn' : 'badge badge--error';

  const handleCopy = () => {
    if (!tunnel.url) return;
    void copyTextToClipboard(tunnel.url).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <Row
      name="Remote access"
      help={`${tunnel.mode === 'quick' ? 'Temporary address' : 'Your own address'}${isActive ? ` · up ${uptime}m` : ''}`}
      control={<span className={pillClass}>{statusLabel}</span>}
    >
      {tunnel.url && (
        <div className="flex items-center gap-3">
          <a className="mono-url min-w-0" href={tunnel.url} target="_blank" rel="noreferrer">{tunnel.url}</a>
          <button type="button" className="link shrink-0" onClick={handleCopy}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}
    </Row>
  );
};

interface GoogleStatus {
  connected: boolean;
  email: string | null;
  services: Record<string, boolean>;
  lastActivity: string | null;
  todayActivity: { reads: number; writes: number };
}

const GoogleWorkspaceRow = ({ read }: { read: GuardedLoad<GoogleStatus> }) => {
  const status = read.data;

  if (read.status === 'failed') return <LoadFailed what="the Google account" onRetry={() => void read.refresh()} />;
  if (!status?.connected) return null;

  const enabledServices = Object.entries(status.services)
    .filter(([, v]) => v)
    .map(([k]) => k.charAt(0).toUpperCase() + k.slice(1));

  const today = `${status.todayActivity.reads} reads, ${status.todayActivity.writes} changes today`;
  const last = status.lastActivity ? ` · last activity ${formatDate(status.lastActivity)}` : '';

  return (
    <Row
      name="Google Workspace"
      help={`${status.email ? `${status.email} · ` : ''}${today}${last}`}
      control={<span className="badge badge--good">Connected</span>}
    >
      {enabledServices.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {enabledServices.map(svc => <span key={svc} className="badge">{svc}</span>)}
        </div>
      )}
    </Row>
  );
};

export const Health = () => {
  const [health, setHealth] = useState<HealthData | null>(null);
  // null: not read yet, which is not the same as none.
  const [logs, setLogs] = useState<LogEntry[] | null>(null);
  const [logsFailed, setLogsFailed] = useState(false);
  const logReads = useRequestGuard();
  const [levelFilter, setLevelFilter] = useState<string>('');
  const [componentFilter, setComponentFilter] = useState<string>('');
  const [loading, setLoading] = useState(true);
  // `lastOk`: when getHealth last answered; `pollFailed`: the latest check did not.
  const [lastOk, setLastOk] = useState<number | null>(null);
  const [pollFailed, setPollFailed] = useState(false);
  const [providerStatuses, setProviderStatuses] = useState<ProviderStatus[] | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [watchersFailed, setWatchersFailed] = useState(false);
  const [watchdog, setWatchdog] = useState<WatchdogStatus | null>(null);
  const [imBridge, setImBridge] = useState<IMBridgeStatus | null>(null);
  const [resources, setResources] = useState<api.ResourceData | null>(null);
  const [tunnel, setTunnel] = useState<TunnelCardStatus | null>(null);
  const google = useGuardedLoad('/google/status', (path) => api.request<GoogleStatus>(path));
  const [typedTo, setTestTo] = useDraft<string | undefined>('health:test-to', undefined);
  const [testMsg, setTestMsg] = useDraft('health:test-message', '');
  // The owner's own address until something else is typed.
  const testTo = typedTo ?? imBridge?.ownerAddress ?? '';
  const [sendingTest, setSendingTest] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const { subscribe } = useWebSocket();

  const load = useCallback(async () => {
    let healthResult, providerResult, watchdogResult, imResult, resourceResult, tunnelResult;
    try {
      [healthResult, providerResult, watchdogResult, imResult, resourceResult, tunnelResult] =
        await Promise.all([
          api.getHealth(),
          api.getProviderHealth(),
          api.getWatchdogStatus(),
          api.getIMBridgeStatus(),
          api.getResources(),
          api.request<TunnelCardStatus>('/system/tunnel'),
        ]);

      if (healthResult?.ok) { setHealth(healthResult.data); setLastOk(Date.now()); }
      setPollFailed(!healthResult?.ok);
      setCheckFailed([providerResult, watchdogResult, imResult, resourceResult, tunnelResult].some((r) => !r?.ok));
      // A locally run provider is polled, not called, so it carries no call history.
      if (providerResult?.ok) {
        setProviderStatuses(providerResult.data.map(p => ({ ...p, lastSuccess: p.lastSuccess ?? null, errorCount: p.errorCount ?? 0 })));
      }
      // No remap: api.ts declares what these two routes actually emit, so the payload is the state.
      if (watchdogResult?.ok) setWatchdog(watchdogResult.data);
      if (imResult?.ok) {
        setImBridge(imResult.data);
      }
      if (resourceResult?.ok) setResources(resourceResult.data);
      if (tunnelResult?.ok) setTunnel(tunnelResult.data);
    } catch {
      // Initial load failed; the page renders with whatever data arrived
      // plus live websocket updates. Individual sections degrade gracefully.
      setPollFailed(true);
    }
    setLoading(false);
  }, []);

  // Re-run load() on a steady interval so provider/DB status stays fresh while the page is mounted.
  useEffect(() => {
    void load();
    const pollTimer = setInterval(() => void load(), HEALTH_POLL_INTERVAL_MS);
    return () => clearInterval(pollTimer);
  }, [load]);

  const matchesFilters = useCallback(
    (log: LogEntry) => (!levelFilter || log.level === levelFilter) && (!componentFilter || log.component === componentFilter),
    [levelFilter, componentFilter],
  );

  // Live log events. Only matching rows enter the 200-row buffer, so they cannot push matches out.
  useEffect(() => {
    const unsub = subscribe('log:entry', (event: WsEvent) => {
      const e = event as LogEntryEvent;
      if (matchesFilters(e.entry)) setLogs((prev) => prev && [...prev.slice(-199), e.entry]);
    });
    return unsub;
  }, [subscribe, matchesFilters]);

  // Resource warnings ARE emitted server-side (resource-monitor), so this stays a live push.
  useEffect(() => {
    const unsub = subscribe('resource:warning' as string, async () => {
      const result = await api.getResources();
      if (result.ok) setResources(result.data);
    });
    return unsub;
  }, [subscribe]);

  const refreshLogs = useCallback(async () => {
    const ticket = logReads.begin();
    const result = await api.getLogs(
      levelFilter || undefined,
      componentFilter || undefined,
      100,
    );
    if (!logReads.isCurrent(ticket)) return;
    if (result.ok) setLogs(result.data);
    setLogsFailed(!result.ok);
  }, [levelFilter, componentFilter, logReads]);

  // Refresh when filters change
  useEffect(() => {
    refreshLogs();
  }, [refreshLogs]);

  const filteredLogs = (logs ?? []).filter(matchesFilters);
  const logsUnknown = logs === null || (logsFailed && filteredLogs.length === 0);

  const components = Array.from(new Set((logs ?? []).map((l) => l.component))).sort();

  const handleSendTest = async () => {
    if (!testTo.trim() || !testMsg.trim()) return;
    setTestResult(null);
    setSendingTest(true);
    const res = await api.sendTestIMessage(testTo.trim(), testMsg.trim());
    if (res.ok) {
      setTestMsg('');
      setTestResult({ ok: true, text: 'Sent.' });
    } else {
      // The text stays in the box: on a failed send the owner still has the
      // message to fix or retry, and the bridge's own reason is next to the
      // button.
      setTestResult({ ok: false, text: res.error });
    }
    setSendingTest(false);
  };

  if (loading) return <div className="vitals"><PanelHead title="Vitals" /><Loading /></div>;

  // The Mac's memory comes only from the resources read; the health read's figure is the Dojo's own heap.
  const memUsedMb = resources ? resources.memory.used : null;
  const memTotalMb = resources ? resources.memory.total : null;
  const memPct = resources?.memory?.percentage ?? null;
  const cpuPct = resources?.cpu?.usage ?? null;

  // Overall posture for the header pill: down if DB is errored or any
  // provider is unhealthy, else nominal.
  const anyProviderDown = (providerStatuses ?? []).some(p => !p.healthy);
  const dbDown = health?.db === 'error';
  // A box that could not write its tool manuals is serving agents the PREVIOUS
  // version's instructions, silently; toolDocsShortfall is the shared rule the boot log reads too.
  const toolDocsWarning = toolDocsShortfall(health?.toolDocs);
  const overallDown = dbDown || anyProviderDown || toolDocsWarning !== null;
  const unreachable = health === null || pollFailed;
  const lock = resources?.ollamaLock;
  const ollama = resources?.ollama;
  const bar = (pct: number) => <div className="bar"><i style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></div>;
  const value = (text: string, tone = '') => <span className={`t-value ${tone}`}>{text}</span>;

  // A box with no Ollama provider reads as stopped too; that is nothing to mend.
  const usesOllama = (providerStatuses ?? []).some((p) => p.type === 'ollama');
  const ollamaStopped = usesOllama && !!ollama && !ollama.running;
  const waiting = (lock?.queuedRequests ?? 0) + (lock?.sameModelWaiters ?? 0);
  const readings = [
    health && `Up ${formatUptime(health.uptime)}`,
    memPct != null && `memory ${memPct.toFixed(0)}%`,
    cpuPct != null && `CPU ${cpuPct.toFixed(0)}%`,
  ].filter(Boolean).join(', ');

  const imDown = !!imBridge?.enabled && !imBridge.connected;
  const tunnelDown = tunnel?.enabled && tunnel.status !== 'active' ? tunnel.status : null;
  const notRunning = [
    !watchdog ? 'Watchdog unavailable' : !watchdog.running && 'Watchdog stopped',
    !imBridge ? 'iMessage unavailable' : imDown && 'iMessage disconnected',
    !tunnel ? 'Remote access unavailable' : tunnelDown && `Remote access ${tunnelDown === 'starting' ? 'starting' : 'inactive'}`,
    google.status === 'failed' && 'Google unavailable',
  ].filter(Boolean).join(', ');
  const serviceFailed = watchdog?.running === false || imDown
    || (tunnelDown !== null && tunnelDown !== 'starting') || testResult?.ok === false;
  // "All good" is said only when nothing is stopped and every read answered.
  const needsALook = serviceFailed || ollamaStopped || checkFailed || watchersFailed || logsFailed || google.status === 'failed';
  const overallLabel = overallDown
    ? (dbDown ? 'Database error' : anyProviderDown ? 'Provider issue' : 'Tool manuals incomplete')
    : unreachable ? "Can't reach the server" : needsALook ? 'Needs a look' : 'All good';
  const overallTone = overallDown || unreachable ? 'badge--error' : needsALook ? 'badge--warn' : 'badge--good';

  return (
    <div className="vitals">
      <PanelHead title="Vitals">
        <span className={`badge ${overallTone}`}>{overallLabel}</span>
      </PanelHead>

      {pollFailed && health !== null && lastOk !== null && (
        <Note kind="warn">Showing the last good reading from <When at={new Date(Number(lastOk)).toISOString()} />; the latest check failed.</Note>
      )}

      {/* Tool manuals, shown ONLY when something is missing. A complete set needs no row;
          the rule itself is silent both when nothing is missing and before boot has measured. */}
      {toolDocsWarning && (
        <Note kind="warn">
          <strong>Tool manuals incomplete.</strong> {toolDocsWarning}
        </Note>
      )}

      <HealerVitals />

      <div className="anim">
      <FoldCard
        name="This Mac"
        needs={dbDown || ollamaStopped}
        closed={(
          <div className="flex items-center gap-2 flex-wrap">
            <span className="t-desc">{readings || 'No reading yet'}</span>
            {dbDown && <span className="badge badge--error">Database error</span>}
            {ollamaStopped && <span className="badge badge--warn">Ollama stopped</span>}
            {waiting > 0 && <span className="badge badge--warn">{waiting} waiting</span>}
          </div>
        )}
      >
        <Row name="Uptime" control={value(health ? formatUptime(health.uptime) : '--')} />
        <Row name="Agents" control={value(health ? String(health.agents) : '--')} />
        <Row name="Database" control={value(health?.db === 'ok' ? 'OK' : health ? 'Error' : '--', health?.db === 'error' ? 'text-error-ink' : '')} />
        <Row name="Memory" control={value(memUsedMb != null && memTotalMb != null
          ? `${formatBytes(memUsedMb * 1024 * 1024)} / ${formatBytes(memTotalMb * 1024 * 1024)}${memPct != null ? ` · ${memPct.toFixed(0)}%` : ''}`
          : '--')}>
          {memPct != null && bar(memPct)}
        </Row>
        {cpuPct != null && <Row name="CPU" control={value(`${cpuPct.toFixed(0)}%`)}>{bar(cpuPct)}</Row>}
        {ollama && (
          <Row
            name="Ollama"
            help={lock && lock.slots.length > 0
              ? `In memory: ${lock.slots.map(s => s.activeRequests > 0 ? `${s.modelName} (busy)` : s.modelName).join(', ')}`
              : undefined}
            control={value(
              ollama.running
                ? `Running${ollama.models.length > 0 ? ` · ${ollama.models.length} model${ollama.models.length !== 1 ? 's' : ''} installed` : ''}`
                : 'Stopped',
              ollama.running ? 'text-good-ink' : ollamaStopped ? 'text-error-ink' : '',
            )}
          />
        )}
        {lock && lock.queuedRequests > 0 && (
          <Note kind="warn" className="mb-3">
            {lock.queuedRequests} request{lock.queuedRequests !== 1 ? 's' : ''} waiting
            {lock.queuedModels.length > 0 && <> for {lock.queuedModels.map(m => m.modelName).join(', ')}</>}
            . Using one local model would be faster.
          </Note>
        )}
        {lock && lock.sameModelWaiters > 0 && (
          <Note kind="warn" className="mb-3">
            {lock.sameModelWaiters} request{lock.sameModelWaiters !== 1 ? 's' : ''} waiting their turn
            {lock.sameModelWaitingModels.length > 0 && (
              <> ({lock.sameModelWaitingModels.map(m => `${m.modelName} · ${m.count}`).join(', ')})</>
            )}
            . A local model answers one at a time.
          </Note>
        )}
      </FoldCard>
      </div>

      <WatcherCards onFailed={setWatchersFailed} />

      <section>
        <div className="t-label mb-2">Providers</div>
        {providerStatuses
          ? <ProviderHealth providers={providerStatuses} />
          : <LoadFailed what="the providers" onRetry={() => void load()} />}
      </section>

      <div className="anim">
      <FoldCard
        name="Services"
        needs={serviceFailed}
        closed={<p className="t-desc">{notRunning || 'All running'}</p>}
      >
        <Row
          name="Watchdog"
          help={watchdog ? `Last check ${formatRelative(watchdog.lastHeartbeat) || 'never'}` : undefined}
          control={watchdog
            ? <span className={`badge ${watchdog.running ? 'badge--good' : 'badge--error'}`}>{watchdog.running ? 'Running' : 'Stopped'}</span>
            : <span className="t-desc">Unavailable</span>}
        >
          {watchdog?.lastAlert && (
            <p className="t-desc">Last alert: {watchdog.lastAlert.message} · {formatRelative(watchdog.lastAlert.at)}</p>
          )}
        </Row>
        {/* No "Last received" / "Last sent": getIMBridgeStatus() carries neither; the pill is the real status. */}
        <Row
          name="iMessage"
          control={imBridge
            ? <span className={`badge ${imBridge.connected ? 'badge--good' : imBridge.enabled ? 'badge--warn' : ''}`}>{imBridge.connected ? 'Connected' : imBridge.enabled ? 'Disconnected' : 'Off'}</span>
            : <span className="t-desc">Unavailable</span>}
        >
          {imBridge?.enabled && (
            <div className="flex flex-wrap items-center gap-2" data-unsaved={!!testMsg || testTo !== (imBridge.ownerAddress ?? '')}>
              <input
                type="text"
                value={testTo}
                onChange={(e) => { setTestTo(e.target.value); setTestResult(null); }}
                placeholder="To (phone or email)"
                aria-label="Send the test to"
                className="flex-1 basis-40"
              />
              <input
                type="text"
                value={testMsg}
                onChange={(e) => { setTestMsg(e.target.value); setTestResult(null); }}
                placeholder="Test message..."
                aria-label="Test message"
                className="flex-[2] basis-40"
              />
              <Button small busy={sendingTest} onClick={handleSendTest} disabled={sendingTest || !testTo.trim() || !testMsg.trim()}>Send</Button>
              {testResult && <span className={`t-desc ${testResult.ok ? 'text-good-ink' : 'text-error-ink'}`}>{testResult.text}</span>}
            </div>
          )}
        </Row>
        <RemoteAccessRow tunnel={tunnel} />
        <GoogleWorkspaceRow read={google} />
      </FoldCard>
      </div>

      <section>
        <div className="flex items-center gap-2 mb-2">
          <span className="t-label">Logs</span>
          {!logsUnknown && <span className="t-desc ml-auto">{filteredLogs.length} entries</span>}
        </div>
        <div className="toolbar">
          <Select aria-label="Level" value={levelFilter} onChange={(e) => setLevelFilter(e.target.value)}>
            <option value="">All levels</option>
            <option value="debug">Debug</option>
            <option value="info">Info</option>
            <option value="warn">Warn</option>
            <option value="error">Error</option>
          </Select>
          <Select aria-label="Source" value={componentFilter} onChange={(e) => setComponentFilter(e.target.value)}>
            <option value="">All sources</option>
            {components.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </Select>
        </div>
        {logsFailed && <LoadFailed what="the log" onRetry={() => void refreshLogs()} />}
        {logsUnknown ? null : filteredLogs.length === 0 ? (
          <div className="empty">No log entries</div>
        ) : (
          <div className="card vlog">
            {filteredLogs.map((log, i) => <LogRow key={`${log.timestamp}-${i}`} log={log} />)}
          </div>
        )}
      </section>
    </div>
  );
};

const LogRow = ({ log }: { log: LogEntry }) => {
  const [expanded, setExpanded] = useState(false);
  const hasMeta = log.meta && Object.keys(log.meta).length > 0;

  return (
    <div className="vlog__row">
      <div className="vlog__line">
        <span className="vlog__when t-desc whitespace-nowrap"><When at={log.timestamp} /></span>
        <span className="vlog__level"><span className={`badge ${levelPill[log.level] ?? ''}`}>{log.level}</span></span>
        <span className="vlog__source t-desc break-words">{log.component}</span>
        <span className="vlog__text t-desc text-ink-2">
          {log.message}
          {hasMeta && (
            <button type="button" className="link ml-2" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
              {expanded ? 'less' : 'more'}
            </button>
          )}
        </span>
      </div>
      {expanded && hasMeta && <pre className="vlog__meta">{JSON.stringify(log.meta, null, 2)}</pre>}
    </div>
  );
};
