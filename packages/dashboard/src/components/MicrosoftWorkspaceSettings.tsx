import { useState, useEffect } from 'react';
import * as api from '../lib/api';
import { MicrosoftActivityLog } from './MicrosoftActivityLog';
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
  accountType: 'msa' | 'entra' | null;
  enabled: boolean;
  connected: boolean;
  services: Record<string, boolean>;
  watchEmail: boolean;
  sendEmail: boolean;
  lastVerified: string | null;
}

interface MsStatus {
  clientId: string;
  accounts: AccountView[];
  maxPerKind: number;
  lastActivity: string | null;
  todayActivity: { reads: number; writes: number };
  officeTools: { status: 'not_installed' | 'installing' | 'installed' | 'failed'; error: string | null };
}

const serviceList = [
  { key: 'outlook', label: 'Outlook Email', desc: 'Read and send emails' },
  { key: 'calendar', label: 'Calendar', desc: 'View and create events' },
  { key: 'onedrive', label: 'OneDrive', desc: 'List, read, and upload files' },
  { key: 'teams', label: 'Teams', desc: 'Send messages', entraOnly: true },
  { key: 'contacts', label: 'Contacts', desc: 'Read and manage contacts' },
  { key: 'onenote', label: 'OneNote', desc: 'Read and write notebook pages' },
  { key: 'tasks', label: 'To Do', desc: 'Read and manage tasks' },
];

const TITLES: Record<Slot, string> = { agent: "Agent's Microsoft Accounts", user: "User's Microsoft Accounts" };

interface ConnectingState {
  key: string;
  kind: Slot;
  mode: 'add' | 'reconnect';
  baselineCount: number;
  baselineVerified: string | null;
}

export const MicrosoftWorkspaceSettings = () => {
  const [status, setStatus] = useState<MsStatus | null>(null);
  const [showActivity, setShowActivity] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);   // the account a disconnect is asked about
  const [openServices, setOpenServices] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<ConnectingState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Which account card the message belongs under (a refusal on a user account must not appear under the agent's).
  const [errorKind, setErrorKind] = useState<Slot>('agent');
  const { isCollapsed, toggle } = usePanelCollapse('channels.collapse.microsoft', true);

  useEffect(() => {
    loadStatus();
    const params = new URLSearchParams(window.location.search);
    if (params.get('error')) setError(params.get('error'));
  }, []);

  useEffect(() => {
    if (!connecting) return;
    let elapsed = 0;
    const interval = setInterval(async () => {
      elapsed += 3000;
      const data = await api.request<MsStatus>('/microsoft/status');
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
    const data = await api.request<MsStatus>('/microsoft/status');
    if (data.ok) { setLoadError(null); setStatus(data.data); } else setLoadError(data.error);
  };

  const openOAuth = (authUrl: string) => window.open(authUrl, '_blank');

  const handleAdd = async (kind: Slot, isFirst: boolean) => {
    setError(null);
    setErrorKind(kind);
    const connected = (status?.accounts ?? []).filter(a => a.kind === kind && a.connected);
    setConnecting({ key: `add:${kind}`, kind, mode: 'add', baselineCount: connected.length, baselineVerified: null });
    const redirectUri = 'http://localhost:3001/api/microsoft/callback';
    const path = isFirst ? `/microsoft/connect?slot=${kind}` : `/microsoft/connect?add=true&kind=${kind}`;
    const result = await api.request<{ authUrl: string }>(path, { method: 'POST', body: JSON.stringify({ redirectUri }) });
    if (result.ok) openOAuth(result.data.authUrl);
    else { setError(result.error); setConnecting(null); }
  };

  const handleReconnect = async (acc: AccountView) => {
    setError(null);
    setErrorKind(acc.kind);
    setConnecting({ key: acc.id, kind: acc.kind, mode: 'reconnect', baselineCount: 0, baselineVerified: acc.lastVerified });
    const redirectUri = 'http://localhost:3001/api/microsoft/callback';
    const result = await api.request<{ authUrl: string }>(`/microsoft/connect?accountId=${acc.id}`, { method: 'POST', body: JSON.stringify({ redirectUri }) });
    if (result.ok) openOAuth(result.data.authUrl);
    else { setError(result.error); setConnecting(null); }
  };

  const handleDisconnect = async (acc: AccountView) => {
    setAsking(null);
    setError(null);
    setErrorKind(acc.kind);
    const result = await api.request(`/microsoft/disconnect?accountId=${acc.id}`, { method: 'POST' });
    if (!result.ok) setError(result.error);
    await loadStatus();
  };

  const handleToggle = async (path: 'services' | 'watch-email' | 'send-email', acc: AccountView, body: Record<string, unknown>) => {
    setError(null);
    setErrorKind(acc.kind);
    const result = await api.request(`/microsoft/${path}?accountId=${acc.id}`, { method: 'PUT', body: JSON.stringify(body) });
    if (!result.ok) setError(result.error);
    await loadStatus();
  };

  const handleInstallOffice = async () => {
    setError(null);
    setErrorKind('agent');
    const result = await api.request('/microsoft/install-office-tools', { method: 'POST' });
    if (!result.ok) { setError(result.error); return; }
    setTimeout(loadStatus, 5000);
  };

  // A failed load says so and offers Retry; only a load still in flight shows Loading.
  if (!status) {
    if (!loadError) return <Loading />;
    return <div className="card"><Row title name="Microsoft" /><LoadFailed what="your Microsoft accounts" error={loadError} onRetry={loadStatus} /></div>;
  }

  const renderAccount = (acc: AccountView) => {
    const isPrimary = acc.position === 1;
    const isReconnecting = connecting?.key === acc.id;
    const outlookOn = acc.services.outlook ?? true;

    const leave = isPrimary ? 'Disconnect' : 'Remove';
    const who = acc.email ?? `${acc.kind} account`;
    const usable = serviceList.filter(svc => !(svc.entraOnly && acc.accountType === 'msa'));
    const on = usable.filter(svc => acc.services[svc.key] ?? true).length;

    return (
      <div key={acc.id} className="border-t border-hair [overflow-wrap:anywhere]">
        <Row
          name={acc.email ?? '(no email)'}
          help={[acc.accountType === 'entra' ? 'Work/School' : 'Personal', !acc.connected ? 'Disconnected' : acc.lastVerified && `Verified ${formatDateShort(acc.lastVerified)}`, isPrimary && 'primary'].filter(Boolean).join(' \u00b7 ') || undefined}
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
                help={outlookOn ? undefined : 'Turn Outlook on first.'}
                on={acc.watchEmail && outlookOn}
                disabled={!outlookOn}
                onChange={(on) => handleToggle('watch-email', acc, { enabled: on })}
              />
              <SwitchRow
                name={acc.kind === 'user' ? 'The agent may send as me' : 'The agent may send from this account'}
                help={outlookOn ? `Lets your agent send, reply, forward, answer invitations, invite guests, share files and post in Teams from ${acc.email ?? 'this account'}.` : 'Turn Outlook on first.'}
                on={acc.sendEmail && outlookOn}
                disabled={!outlookOn}
                onChange={(on) => handleToggle('send-email', acc, { enabled: on })}
              />
              <Row name="Services" open={openServices === acc.id} onToggle={() => setOpenServices(openServices === acc.id ? null : acc.id)}
                control={<span className="t-desc">{on} of {usable.length}</span>}>
                {serviceList.map(svc => {
                  const blocked = !usable.includes(svc);
                  return (
                    <SwitchRow key={svc.key} name={svc.label} help={blocked ? 'Work or school only' : undefined}
                      on={!blocked && (acc.services[svc.key] ?? true)} disabled={blocked}
                      onChange={(on) => handleToggle('services', acc, { [svc.key]: on })} />
                  );
                })}
              </Row>
              {acc.sendEmail && outlookOn && (
                <ChannelSafeSenders
                  configKey={`outlook_approved_senders_${acc.id}`}
                  channelLabel="Outlook"
                  description="Your agent emails these people back on its own when they reply (Re:). Each account has its own list."
                  addressPlaceholder="name@example.com"
                />
              )}

              {isPrimary && acc.accountType === 'entra' && acc.services.teams && (
                <ChannelSafeSenders
                  configKey="teams_approved_senders"
                  channelLabel="Teams"
                  description="Your agent answers these people's Teams messages on its own. Others only show as notices."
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
                      {a.accountType && <span className="t-desc">{a.accountType === 'entra' ? 'Work/School' : 'Personal'}</span>}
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
                <Button kind="main" busy={adding} onClick={() => handleAdd(kind, true)} className="w-full">Sign in with Microsoft</Button>
                {adding && <p className="t-desc">Finish signing in in your browser.</p>}
                {kind === 'agent' && <p className="t-desc">Work account asking for admin approval? Your admin approves once.</p>}
                <p className="t-desc">
                  No Microsoft account?{' '}
                  <a href="https://signup.live.com/" target="_blank" rel="noopener noreferrer"
                    className="link">Create one <Icon name="external" small /></a>
                </p>
              </div>
            )}

            {!collapsed && hasRows && (
              <div>
                {accounts.map(renderAccount)}

                {/* Office Document Tools: machine-level install, shown once under the agent kind. */}
                {kind === 'agent' && (
                  <div className="border-t border-hair">
                    <Row
                      name="Office documents"
                      help="Creates Word, Excel and PowerPoint files."
                      control={status.officeTools.status === 'installed' ? <span className="badge badge--good">Ready</span>
                        : status.officeTools.status === 'installing' ? <span className="badge badge--on">Installing...</span>
                        : <Button small onClick={handleInstallOffice}>{status.officeTools.status === 'failed' ? 'Retry' : 'Install'}</Button>}
                    >
                      {status.officeTools.status === 'failed' && status.officeTools.error && <Note kind="error">{status.officeTools.error}</Note>}
                    </Row>
                  </div>
                )}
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

      {showActivity && <div className="card"><MicrosoftActivityLog /></div>}
    </>
  );
};
