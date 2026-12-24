// ── Settings, Dojo: the Remote access row (Cloudflare Tunnel).

import { SETTINGS_CARDS } from '@dojo/shared';
import { copyTextToClipboard } from '../../lib/clipboard';
import { useTunnel } from './useTunnel';
import { Button, Choice, Field, LoadFailed, Note, Row, Switch, Loading, useFold } from '../ui';

const Out = ({ href, children }: { href: string; children: string }) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className="link">{children}</a>
);

export const RemoteAccessSettings = () => {
  const {
    status, loading, loadError, mode, setMode, token, setToken, namedUrl, setNamedUrl,
    acting, installing, actionError, load,
    handleSaveNamedUrl, handleEnable, handleDisable, handleInstall,
  } = useTunnel();
  const error = actionError ?? status?.error;
  const { fold, setOpen } = useFold(!!loadError || !!error);

  const active = status?.status === 'active';
  const starting = status?.status === 'starting';
  // Turned on stays on while a tunnel that is down waits for its next try; `live` is the tunnel itself.
  const on = status?.enabled === true;
  const live = active || starting;
  // A live tunnel shows its own kind; the person's pick counts only while none is up.
  const kind = live ? status!.mode : mode;
  const address = <input type="text" value={namedUrl} aria-label="Public address" placeholder="https://dojo.example.com" onChange={(e) => setNamedUrl(e.target.value)} />;

  // Turned on, the row opens: the address is what the person came for.
  const turn = (to: boolean) => { if (to) { setOpen(true); void handleEnable(); } else void handleDisable(); };

  return (
    <Row name={SETTINGS_CARDS.remoteAccess.title} {...fold} control={<>
      {(loading || starting) && <Loading inline label={starting ? 'Starting' : undefined} />}
      {/* only claimed when the status actually ARRIVED */}
      {status && !status.cloudflaredInstalled && <Button small busy={installing} onClick={handleInstall}>Install cloudflared</Button>}
      {status?.cloudflaredInstalled && <>
        {live && <span className="dot dot--warn" role="img" aria-label="Reachable from the internet" data-tip="Reachable from the internet" />}
        <Switch label={SETTINGS_CARDS.remoteAccess.title} on={on} disabled={acting} onChange={turn} />
      </>}
    </>}>
      {loadError && <LoadFailed what="the tunnel status" error={loadError} onRetry={() => { void load(); }} />}
      {error && <Note kind="error">{error}</Note>}
      {!live && <p className="t-desc">Reach your Dojo from anywhere, through a Cloudflare tunnel.</p>}

      {status?.cloudflaredInstalled && <>
        {active && status.url && (
          <div className="flex items-center gap-2">
            <a href={status.url} target="_blank" rel="noopener noreferrer" className="well t-value flex-1 min-w-0 px-3 py-2 break-all">{status.url}</a>
            <Button small onClick={() => { void copyTextToClipboard(status.url!); }}>Copy</Button>
          </div>
        )}
        {/* a named tunnel without its URL can be given one without turning it off */}
        {active && status.mode === 'named' && !status.url && <>
          <p className="t-desc">Add the public address you set up in Cloudflare.</p>
          <div className="flex items-center gap-2">
            {address}
            <Button small onClick={handleSaveNamedUrl} disabled={acting || !namedUrl.trim()}>Save</Button>
          </div>
        </>}

        <Choice label="Kind of tunnel" value={kind} onChange={setMode}
          options={[{ v: 'quick' as const, l: 'Quick' }, { v: 'named' as const, l: 'Named' }].map((o) => ({ ...o, off: live && o.v !== kind }))} />
        {live && <Note kind="warn">Reachable from the internet. Use a strong password.</Note>}
        {!live && mode === 'quick' && <p className="t-desc">No account needed. A random address that changes at every restart.</p>}
        {!live && mode === 'named' && <>
          <p className="t-desc">
            The same address every time. Needs a free Cloudflare account and a domain on it.{' '}
            <Out href="https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/get-started/create-remote-tunnel/">Cloudflare guide</Out>
          </p>
          <Field label="1. Get the token">
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Cloudflare tunnel token (eyJ...)" />
          </Field>
          <ol className="t-desc list-decimal pl-4 space-y-1">
            <li>Sign in at <Out href="https://one.dash.cloudflare.com/">one.dash.cloudflare.com</Out> (not dash.cloudflare.com). Pick a team name the first time.</li>
            <li>Go to Networks, Connectors, Cloudflare Tunnels, Create a tunnel.</li>
            <li>Choose Cloudflared, name it (for example dojo) and save.</li>
            <li>In the install command shown, copy only the long token starting with eyJ, after &quot;service install&quot;.</li>
          </ol>
          <Field label="2. Give it an address">{address}</Field>
          <ol className="t-desc list-decimal pl-4 space-y-1">
            <li>In your tunnel, open Published application routes, Add a route.</li>
            <li>Pick a subdomain and your domain. Type HTTP (not HTTPS), URL localhost:3001, then save.</li>
            <li>Paste the address here.</li>
          </ol>
          <p className="t-desc">
            No domain there? <Out href="https://dash.cloudflare.com/">Add one (free)</Out> or buy one through Cloudflare (about $8 to $10 a year).
          </p>
          <Button kind="main" small busy={acting} onClick={handleEnable} disabled={!token.trim()}>Connect</Button>
        </>}
      </>}
    </Row>
  );
};
