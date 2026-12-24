import { useState, useEffect } from 'react';
import * as api from '../lib/api';
import { GoogleActivityLog } from './GoogleActivityLog';
import { ChannelSafeSenders } from './ChannelSafeSenders';
import { usePanelCollapse } from '../hooks/usePanelCollapse';
import { formatDateShort } from '../lib/dates';
import { Button, Icon, LoadFailed, Loading, Menu, Note, Question, Row, SwitchRow } from './ui';

type Slot = 'agent' | 'user';

interface AccountView {
  id: string;
  kind: Slot;
  position: number;
  email: string | null;
  enabled: boolean;
  connected: boolean;
  services: Record<string, boolean>;
  watchEmail: boolean;
  sendEmail: boolean;
  lastVerified: string | null;
}

interface SlotInfo {
  missingScopes?: string[];
}

interface GoogleStatus {
  slots: { agent: SlotInfo; user: SlotInfo };
  accounts: AccountView[];
  maxPerKind: number;
  lastActivity: string | null;
  todayActivity: { reads: number; writes: number };
}

const services = [
  { key: 'gmail', label: 'Gmail', desc: 'Search, read, and send emails' },
  { key: 'calendar', label: 'Calendar', desc: 'View and create events' },
  { key: 'drive', label: 'Drive', desc: 'List, read, and upload files' },
  { key: 'docs', label: 'Docs', desc: 'Read and create documents' },
  { key: 'sheets', label: 'Sheets', desc: 'Read and write spreadsheets' },
  { key: 'slides', label: 'Slides', desc: 'Create presentations' },
  { key: 'forms', label: 'Forms', desc: 'Create surveys, edit questions, read responses' },
];

const TITLES: Record<Slot, string> = { agent: "Agent's Google Accounts", user: "User's Google Accounts" };

function scopeLabel(scope: string): string | null {
  if (scope === 'openid') return null;
  if (scope === 'email' || scope.includes('/userinfo.email')) return null;
  if (scope === 'profile' || scope.includes('/userinfo.profile')) return null;
  if (scope.includes('/forms.')) return 'Forms';
  if (scope.includes('/gmail.')) return 'Gmail';
  if (scope.includes('/calendar')) return 'Calendar';
  if (scope.includes('/drive')) return 'Drive';
  if (scope.includes('/documents')) return 'Docs';
  if (scope.includes('/spreadsheets')) return 'Sheets';
  if (scope.includes('/presentations')) return 'Slides';
  return scope;
}

interface ConnectingState {
  key: string;        // accountId for reconnect; `add:<kind>` for a new connect
  kind: Slot;
  mode: 'add' | 'reconnect';
  baselineCount: number;
  baselineVerified: string | null;
}

export const GoogleWorkspaceSettings = () => {
  const [status, setStatus] = useState<GoogleStatus | null>(null);
  const [showActivity, setShowActivity] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);   // the account a disconnect is asked about
  const [openServices, setOpenServices] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<ConnectingState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Which account card the message belongs under (a refusal on a user account must not appear under the agent's).
  const [errorKind, setErrorKind] = useState<Slot>('agent');
  const { isCollapsed, toggle } = usePanelCollapse('channels.collapse.google', true);

  useEffect(() => { loadStatus(); }, []);

  // While an OAuth window is open, poll status and clear the spinner once the
  // expected change lands (a new account appeared for "add"; the target
  // account re-verified for "reconnect"). Times out after ~2 min.
  useEffect(() => {
    if (!connecting) return;
    let elapsed = 0;
    const interval = setInterval(async () => {
      elapsed += 3000;
      const data = await api.request<GoogleStatus>('/google/status');
      if (data.ok) {
        setStatus(data.data);
        const ofKind = data.data.accounts.filter(a => a.kind === connecting.kind && a.connected);
        const done = connecting.mode === 'add'
          ? ofKind.length > connecting.baselineCount
          : ofKind.some(a => a.id === connecting.key && a.lastVerified !== connecting.baselineVerified);
        if (done) setConnecting(null);
      }
      if (elapsed >= 120000) setConnecting(null);
    }, 3000);
    return () => clearInterval(interval);
  }, [connecting]);

  const loadStatus = async () => {
    const data = await api.request<GoogleStatus>('/google/status');
    if (data.ok) { setLoadError(null); setStatus(data.data); } else setLoadError(data.error);
  };

  const openOAuth = (authUrl: string) => window.open(authUrl, '_blank', 'width=600,height=700');

  // Connect a kind's first account (creates the position-1 row) or add another.
  const handleAdd = async (kind: Slot, isFirst: boolean) => {
    setError(null);
    setErrorKind(kind);
    const connected = (status?.accounts ?? []).filter(a => a.kind === kind && a.connected);
    setConnecting({ key: `add:${kind}`, kind, mode: 'add', baselineCount: connected.length, baselineVerified: null });
    const path = isFirst ? `/google/connect?slot=${kind}` : `/google/connect?add=true&kind=${kind}`;
    const result = await api.request<{ authUrl: string }>(path, { method: 'POST' });
    if (result.ok) openOAuth(result.data.authUrl);
    else { setError(result.error); setConnecting(null); }
  };

  const handleReconnect = async (acc: AccountView) => {
    setError(null);
    setErrorKind(acc.kind);
    setConnecting({ key: acc.id, kind: acc.kind, mode: 'reconnect', baselineCount: 0, baselineVerified: acc.lastVerified });
    const result = await api.request<{ authUrl: string }>(`/google/connect?accountId=${acc.id}`, { method: 'POST' });
    if (result.ok) openOAuth(result.data.authUrl);
    else { setError(result.error); setConnecting(null); }
  };

  const handleDisconnect = async (acc: AccountView) => {
    setAsking(null);
    setError(null);
    setErrorKind(acc.kind);
    const result = await api.request(`/google/disconnect?accountId=${acc.id}`, { method: 'POST' });
    if (!result.ok) setError(result.error);
    await loadStatus();
  };

  const handleToggle = async (
    kindOrPath: 'services' | 'watch-email' | 'send-email',
    acc: AccountView,
    body: Record<string, unknown>,
  ) => {
    setError(null);
    setErrorKind(acc.kind);
    const result = await api.request(`/google/${kindOrPath}?accountId=${acc.id}`, { method: 'PUT', body: JSON.stringify(body) });
    if (!result.ok) setError(result.error);
    await loadStatus();
  };

  // A failed load says so and offers Retry; only a load still in flight shows Loading.
  if (!status) {
    if (!loadError) return <Loading />;
    return <div className="card"><Row title name="Google" /><LoadFailed what="your Google accounts" error={loadError} onRetry={loadStatus} /></div>;
  }

  const renderAccount = (acc: AccountView) => {
    const isPrimary = acc.position === 1;
    const isReconnecting = connecting?.key === acc.id;
    const gmailOn = acc.services.gmail ?? true;
    const missing = isPrimary
      ? Array.from(new Set((status.slots[acc.kind].missingScopes ?? []).map(scopeLabel).filter((l): l is string => l !== null)))
      : [];

    const leave = isPrimary ? 'Disconnect' : 'Remove';
    const who = acc.email ?? `${acc.kind} account`;
    const on = services.filter(svc => acc.services[svc.key] ?? true).length;
    const usable = services.length;

    return (
      <div key={acc.id} className="border-t border-hair [overflow-wrap:anywhere]">
        {missing.length > 0 && (
          <Note kind="warn">
            <p>New permissions available. Reconnect to enable: {missing.join(', ')}</p>
            <Button small busy={isReconnecting} onClick={() => handleReconnect(acc)}>Reconnect</Button>
          </Note>
        )}
        <Row
          name={acc.email ?? '(no email)'}
          help={[!acc.connected ? 'Disconnected' : acc.lastVerified ? `Verified ${formatDateShort(acc.lastVerified)}` : 'Connected', isPrimary && 'primary'].filter(Boolean).join(' \u00b7 ') || undefined}
          control={<>
            <Menu label={`Manage ${who}`} items={[
              { label: 'Reconnect', onPick: () => void handleReconnect(acc) },
              { label: leave, danger: true, onPick: () => setAsking(acc.id) },
            ]} />
          </>}
        >
          {(!acc.connected || isReconnecting) && (
            <Button small busy={isReconnecting} onClick={() => handleReconnect(acc)}>Reconnect</Button>
          )}
          {asking === acc.id && (
            <Question
              ask={isPrimary
                ? `Disconnect ${who}? Tools using this account will stop working.`
                : `Remove ${who}? This account will be deleted from the Dojo.`}
              yes={leave} onYes={() => void handleDisconnect(acc)} onCancel={() => setAsking(null)} />
          )}
          {acc.connected && (
            <div>
              <SwitchRow
                name="Monitor incoming email"
                help={gmailOn ? undefined : 'Turn Gmail on first.'}
                on={acc.watchEmail && gmailOn}
                disabled={!gmailOn}
                onChange={(on) => handleToggle('watch-email', acc, { enabled: on })}
              />
              <SwitchRow
                name={acc.kind === 'user' ? 'The agent may send as me' : 'The agent may send from this account'}
                help={gmailOn ? `Lets your agent send, reply, forward, answer invitations and invite guests from ${acc.email ?? 'this account'}.` : 'Turn Gmail on first.'}
                on={acc.sendEmail && gmailOn}
                disabled={!gmailOn}
                onChange={(on) => handleToggle('send-email', acc, { enabled: on })}
              />
              <Row name="Services" open={openServices === acc.id} onToggle={() => setOpenServices(openServices === acc.id ? null : acc.id)}
                control={<span className="t-desc">{on} of {usable}</span>}>
                {services.map(svc => (
                  <SwitchRow key={svc.key} name={svc.label} on={acc.services[svc.key] ?? true}
                    onChange={(on) => handleToggle('services', acc, { [svc.key]: on })} />
                ))}
              </Row>
              {acc.sendEmail && gmailOn && (
                <ChannelSafeSenders
                  configKey={`gmail_approved_senders_${acc.id}`}
                  channelLabel="Gmail"
                  description="Your agent emails these people back on its own when they reply (Re:). Each account has its own list."
                  addressPlaceholder="name@example.com"
                />
              )}
            </div>
          )}
        </Row>
      </div>
    );
  };

  return (
    <>
      {(['agent', 'user'] as Slot[]).map((kind) => {
        const accounts = status.accounts.filter(a => a.kind === kind).sort((a, b) => a.position - b.position);
        const connectedCount = accounts.filter(a => a.connected).length;
        // Show the account list whenever ROWS exist (connected or not). A
        // disconnected/broken account must stay visible with a Reconnect
        // affordance, never silently vanish into the empty "sign in" state.
        const hasRows = accounts.length > 0;
        const atCap = connectedCount >= status.maxPerKind;
        const adding = connecting?.key === `add:${kind}`;
        const collapsed = isCollapsed(kind);

        return (
          <div key={kind} className={`card space-y-3 ${collapsed ? '' : 'card--open'}`}>
            <Row title name={TITLES[kind]} open={!collapsed} onToggle={() => toggle(kind)}
              control={collapsed && !hasRows && <Button small busy={adding} onClick={() => handleAdd(kind, true)}>Sign in</Button>} />

            {error && kind === errorKind && <Note kind="error">{error}</Note>}

            {collapsed && hasRows && (
              <div className="space-y-2">
                {accounts.map(a => (
                  <div key={a.id} className="flex items-start gap-2 t-body text-ink-2">
                    <span className={`dot mt-1.5 ${a.connected ? '' : 'dot--error'}`} />
                    <div className="min-w-0 flex flex-wrap items-center gap-x-2">
                      <span className="min-w-0 break-all">{a.email ?? a.id}</span>
                      {!a.connected && (
                        <>
                          <span className="t-desc text-error-ink shrink-0">disconnected</span>
                          <Button small busy={connecting?.key === a.id} onClick={() => handleReconnect(a)}>Reconnect</Button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {!collapsed && !hasRows && (
              <div className="space-y-3">
                <Button kind="main" busy={adding} onClick={() => handleAdd(kind, true)} className="w-full">Sign in with Google</Button>
                {adding && <p className="t-desc">Finish signing in in the window that opened.</p>}
                <p className="t-desc">
                  No Google account?{' '}
                  <a href="https://accounts.google.com/signup" target="_blank" rel="noopener noreferrer"
                    className="link">Create one <Icon name="external" small /></a>
                </p>
              </div>
            )}

            {!collapsed && hasRows && (
              <div>
                {accounts.map(renderAccount)}
              </div>
            )}

            {hasRows && (
              <div className="flex flex-wrap items-center gap-2">
                <Button small busy={adding} onClick={() => handleAdd(kind, false)} disabled={adding || atCap}>{atCap ? `Maximum ${status.maxPerKind} reached` : 'Add account'}</Button>
                {!collapsed && kind === 'agent' && (
                  <span className="flex flex-wrap items-center gap-2 ml-auto">
                    {(status.todayActivity?.reads > 0 || status.todayActivity?.writes > 0) && (
                      <span className="t-desc">Today: {status.todayActivity.reads} reads, {status.todayActivity.writes} writes</span>
                    )}
                    <Button kind="word" small onClick={() => setShowActivity(!showActivity)}>{showActivity ? 'Hide activity' : 'Activity log'}</Button>
                  </span>
                )}
              </div>
            )}
          </div>
        );
      })}

      {showActivity && <div className="card"><GoogleActivityLog /></div>}
    </>
  );
};
