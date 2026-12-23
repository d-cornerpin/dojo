import { useState, useEffect } from 'react';
import * as api from '../lib/api';
import { MicrosoftActivityLog } from './MicrosoftActivityLog';
import { ChannelSafeSenders } from './ChannelSafeSenders';
import { CollapseToggle, usePanelCollapse } from './CollapseToggle';
import { LoadFailedTile } from './LoadFailedTile';
import { formatDateShort } from '../lib/dates';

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

const SLOT_META: Record<Slot, { title: string; subtitle: string; addLabel: string }> = {
  agent: {
    title: "Agent's Microsoft Accounts",
    subtitle: "Accounts your agent uses as itself. Up to 5.",
    addLabel: 'Add account',
  },
  user: {
    title: "User's Microsoft Accounts",
    subtitle: "Your own accounts, for your agent to use for you. Up to 5.",
    addLabel: 'Add account',
  },
};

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
    const isPrimary = acc.position === 1;
    const who = acc.email ?? `${acc.kind} account`;
    const msg = isPrimary
      ? `Disconnect ${who}? Tools using this account will stop working.`
      : `Remove ${who}? This account will be deleted from the Dojo.`;
    if (!confirm(msg)) return;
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
    if (!loadError) return <div className="loading-state">Loading...</div>;
    return <LoadFailedTile title="Microsoft" message="Could not load your Microsoft accounts" error={loadError} onRetry={loadStatus} />;
  }

  const renderAccount = (acc: AccountView) => {
    const isPrimary = acc.position === 1;
    const isReconnecting = connecting?.key === acc.id;
    const outlookOn = acc.services.outlook ?? true;

    return (
      <div key={acc.id} className="rounded-lg bg-ui/[0.03] border border-ui/[0.08] p-4 space-y-4">
        <div className="flex items-center gap-3">
          <span className={`w-2 h-2 rounded-full shrink-0 ${acc.connected ? 'bg-cp-teal animate-pulse' : 'bg-cp-coral'}`} />
          <div className="min-w-0 flex-1">
            <p className="text-sm text-ui break-all">{acc.email ?? '(no email)'}</p>
            <p className="fhelp">
              {acc.accountType === 'entra' ? 'Work/School' : 'Personal'}
              {!acc.connected ? ' · disconnected' : acc.lastVerified ? ` · Verified ${formatDateShort(acc.lastVerified)}` : ''}
              {isPrimary ? ' · primary' : ''}
            </p>
          </div>
        </div>

        {acc.connected && (
          <>
            <div className="space-y-1">
              <p className="flabel">Services</p>
              {serviceList.map(svc => {
                const blocked = svc.entraOnly && acc.accountType === 'msa';
                return (
                  <label key={svc.key} className={`flex items-center justify-between py-1.5 ${blocked ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}>
                    <div>
                      <span className="text-sm text-ui">{svc.label}</span>
                      <span className="fhelp ml-2">{svc.desc}</span>
                      {blocked && <span className="fhelp ml-2">(work or school only)</span>}
                    </div>
                    <input type="checkbox" checked={!blocked && (acc.services[svc.key] ?? true)} disabled={blocked}
                      onChange={(e) => !blocked && handleToggle('services', acc, { [svc.key]: e.target.checked })}
                      className="accent-cp-amber shrink-0" />
                  </label>
                );
              })}
            </div>

            <label className="flex items-center justify-between py-1.5 cursor-pointer">
              <div className="min-w-0 pr-3 break-words">
                <span className="text-sm text-ui">Monitor incoming email</span>
                <span className="fhelp block">
                  {outlookOn ? 'Your agent is told when new mail arrives here.' : 'Turn Outlook on first.'}
                </span>
              </div>
              <input type="checkbox" checked={acc.watchEmail && outlookOn} disabled={!outlookOn}
                onChange={(e) => handleToggle('watch-email', acc, { enabled: e.target.checked })}
                className="accent-cp-amber shrink-0 disabled:opacity-30 disabled:cursor-not-allowed" />
            </label>

            <label className="flex items-center justify-between py-1.5 cursor-pointer">
              <div className="min-w-0 pr-3 break-words">
                <span className="text-sm text-ui">{acc.kind === 'user' ? 'The agent may send as me' : 'The agent may send from this account'}</span>
                <span className="fhelp block">
                  {outlookOn ? `Lets your agent send, reply, forward, answer invitations, invite guests, share files and post in Teams from ${acc.email ?? 'this account'}.` : 'Turn Outlook on first.'}
                </span>
              </div>
              <input type="checkbox" checked={acc.sendEmail && outlookOn} disabled={!outlookOn}
                onChange={(e) => handleToggle('send-email', acc, { enabled: e.target.checked })}
                className="accent-cp-amber shrink-0 disabled:opacity-30 disabled:cursor-not-allowed" />
            </label>

            {acc.sendEmail && outlookOn && (
              <ChannelSafeSenders
                configKey={`outlook_approved_senders_${acc.id}`}
                channelLabel={`Outlook (${acc.email ?? acc.id})`}
                description={`Your agent emails these people back on its own when they reply (Re:). Each account has its own list.`}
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
          </>
        )}

        <div className="flex gap-2 pt-1 flex-wrap">
          <button onClick={() => handleReconnect(acc)} disabled={isReconnecting}
            className="btn btn--primary btn--sm">
            {isReconnecting ? 'Waiting for sign-in...' : 'Reconnect'}
          </button>
          <button onClick={() => handleDisconnect(acc)}
            className="btn btn--danger btn--sm ml-auto">
            {isPrimary ? 'Disconnect' : 'Remove'}
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      {(['agent', 'user'] as Slot[]).map((kind) => {
        const meta = SLOT_META[kind];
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
          <div key={kind} className="tile space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="scard__title">{meta.title}</h3>
                {!collapsed && <p className="scard__desc">{meta.subtitle}</p>}
              </div>
              <CollapseToggle collapsed={collapsed} onClick={() => toggle(kind)} label={meta.title} />
            </div>

            {error && kind === errorKind && <div className="note--bad">{error}</div>}

            {collapsed ? (
              <div className="space-y-2">
                {hasRows ? (
                  <>
                    {accounts.map(a => (
                      <div key={a.id} className="flex items-center gap-2 text-sm text-ui/60">
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${a.connected ? 'bg-cp-teal' : 'bg-cp-coral'}`} />
                        <span className="min-w-0 break-all">{a.email ?? a.id}</span>
                        {a.accountType && <span className="fhelp">{a.accountType === 'entra' ? 'Work/School' : 'Personal'}</span>}
                        {!a.connected && <span className="text-[11px] text-cp-coral shrink-0">disconnected</span>}
                      </div>
                    ))}
                    <button onClick={() => handleAdd(kind, false)} disabled={adding || atCap}
                      className="btn btn--sm mt-1">
                      {adding ? 'Waiting for sign-in...' : atCap ? `Maximum ${status.maxPerKind} reached` : meta.addLabel}
                    </button>
                  </>
                ) : (
                  <button onClick={() => handleAdd(kind, true)} disabled={adding}
                    className="btn btn--sm">
                    {adding ? 'Waiting for sign-in...' : 'Sign in'}
                  </button>
                )}
              </div>
            ) : !hasRows ? (
              <div className="space-y-3">
                <button onClick={() => handleAdd(kind, true)} disabled={adding}
                  className="btn btn--primary w-full justify-center">
                  {adding ? 'Waiting for sign-in...' : 'Sign in with Microsoft'}
                </button>
                {adding && (
                  <p className="fhelp">Finish signing in in your browser.</p>
                )}
                {kind === 'agent' && (
                  <p className="fhelp">Work account asking for admin approval? Your admin approves once.</p>
                )}
                <p className="fhelp">
                  No Microsoft account?{' '}
                  <a href="https://signup.live.com/" target="_blank" rel="noopener noreferrer"
                    className="link">Create one ↗</a>
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {accounts.map(renderAccount)}

                {kind === 'agent' && status.todayActivity && (status.todayActivity.reads > 0 || status.todayActivity.writes > 0) && (
                  <div className="fhelp">
                    Today: {status.todayActivity.reads} reads, {status.todayActivity.writes} writes
                  </div>
                )}

                {/* Office Document Tools: machine-level install, shown once under the agent kind. */}
                {kind === 'agent' && (
                  <div className="border-t border-ui/[0.06] pt-3">
                    <div className="flex items-center justify-between mb-1">
                      <p className="flabel mb-0">Office documents</p>
                      <span className={`badge ${status.officeTools.status === 'failed' ? 'text-cp-coral' : 'badge--sensei'}`}>
                        {status.officeTools.status === 'installed' ? 'Ready' :
                         status.officeTools.status === 'installing' ? 'Installing...' :
                         status.officeTools.status === 'failed' ? 'Failed' : 'Not installed'}
                      </span>
                    </div>
                    <p className="fhelp mb-2">Creates Word, Excel and PowerPoint files.</p>
                    {status.officeTools.status === 'failed' && status.officeTools.error && (
                      <p className="note--bad">{status.officeTools.error}</p>
                    )}
                    {(status.officeTools.status === 'not_installed' || status.officeTools.status === 'failed') && (
                      <button onClick={handleInstallOffice}
                        className="btn btn--primary btn--sm">
                        {status.officeTools.status === 'failed' ? 'Retry' : 'Install'}
                      </button>
                    )}
                  </div>
                )}

                <div className="flex items-center gap-2 pt-1">
                  <button onClick={() => handleAdd(kind, false)} disabled={adding || atCap}
                    className="btn btn--sm">
                    {adding ? 'Waiting for sign-in...' : atCap ? `Maximum ${status.maxPerKind} reached` : meta.addLabel}
                  </button>
                  {kind === 'agent' && (
                    <button onClick={() => setShowActivity(!showActivity)}
                      className="btn btn--sm ml-auto">
                      {showActivity ? 'Hide activity' : 'Activity log'}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}

      {showActivity && <div className="tile" style={{ breakInside: 'avoid' }}><MicrosoftActivityLog /></div>}
    </>
  );
};
