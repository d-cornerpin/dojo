// ── Settings → Dojo → the Remote Access card (Cloudflare Tunnel).

import { SETTINGS_CARDS } from '@dojo/shared';
import { copyTextToClipboard } from '../../lib/clipboard';
import { useTunnel } from './useTunnel';
import { Button, Loading, Note } from '../ui';

export const RemoteAccessSettings = () => {
  const {
    status, loading, loadError, mode, setMode, token, setToken, namedUrl, setNamedUrl,
    acting, installing, actionError, load,
    handleSaveNamedUrl, handleEnable, handleDisable, handleInstall,
  } = useTunnel();

  const copyUrl = () => {
    if (status?.url) {
      void copyTextToClipboard(status.url);
    }
  };

  if (loading) return <Loading className="card" />;

  const isActive = status?.status === 'active';
  const isStarting = status?.status === 'starting';

  return (
    <div className="card space-y-3">
      <div>
        <div className="t-title mb-1.5">{SETTINGS_CARDS.remoteAccess.title}</div>
        <div className="t-desc mb-3.5">Reach your Dojo from anywhere, through a Cloudflare tunnel.</div>
      </div>

      {(isActive || isStarting) && (
        <Note kind="warn" className="mb-3">
          Your Dojo can be reached from the internet. Use a strong password (Security tab).
        </Note>
      )}

      {loadError && (
        <Note kind="warn" className="mb-3">
          Could not read the tunnel status: {loadError}{' '}
          <Button small onClick={() => { void load(); }}>Retry</Button>
        </Note>
      )}

      {actionError && <Note kind="error" className="mb-3">{actionError}</Note>}

      {/* only claimed when the status actually ARRIVED */}
      {status && !status.cloudflaredInstalled && (
        <div className="space-y-2">
          <p className="t-desc mt-1.5">cloudflared is not installed.</p>
          <Button kind="main" small busy={installing} onClick={handleInstall}>Install cloudflared</Button>
        </div>
      )}

      {status?.cloudflaredInstalled && (
        <>
          {isActive && (
            <div className="space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="badge badge--good">On</span>
                <span className="t-desc">{status.mode === 'named' ? 'Named tunnel' : 'Quick tunnel'}</span>
                <span className="toolbar__spacer" />
                {status.url && <button type="button" className="link" onClick={copyUrl}>Copy</button>}
              </div>
              {status.url && (
                <a href={status.url} target="_blank" rel="noopener noreferrer" className="mono-url block">{status.url}</a>
              )}
              {/* a named tunnel without its URL can be given one without turning it off */}
              {status.mode === 'named' && !status.url && (
                <div>
                  <p className="t-desc mt-1.5">Add the public address you set up in Cloudflare.</p>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={namedUrl}
                      onChange={(e) => setNamedUrl(e.target.value)}
                      placeholder="https://dojo.example.com"

                      style={{ flex: 1, width: 'auto' }}
                    />
                    <Button kind="main" small onClick={handleSaveNamedUrl} disabled={acting || !namedUrl.trim()}>
                      Save
                    </Button>
                  </div>
                </div>
              )}
              <Button kind="danger" small busy={acting} onClick={handleDisable}>Turn off</Button>
            </div>
          )}

          {isStarting && <span className="badge badge--warn">Starting</span>}

          {status?.error && <Note kind="error" className="mb-3">{status.error}</Note>}

          {!isActive && !isStarting && (
            <div className="space-y-3">
              <div className="space-y-2">
                {([['quick', 'Quick tunnel', 'no account needed'], ['named', 'Named tunnel', 'same address every time']] as const).map(([id, name, hint]) => (
                  <label key={id} className="flex items-center gap-2 cursor-pointer">
                    <input type="radio" name="tunnel-mode" checked={mode === id} onChange={() => setMode(id)} className="w-4 h-4" />
                    <span className="t-desc">{name} <span className="t-desc">({hint})</span></span>
                  </label>
                ))}
              </div>

              {mode === 'quick' && <p className="t-desc mt-1.5">A random address that changes at every restart.</p>}

              {mode === 'named' && (
                <div className="space-y-2">
                  <p className="t-desc mt-1.5">
                    Needs a free Cloudflare account and a domain on it.{' '}
                    <a href="https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/get-started/create-remote-tunnel/" target="_blank" rel="noopener noreferrer" className="link">Cloudflare guide →</a>
                  </p>
                  <div className="t-label mb-1.5">1. Get the token</div>
                  <ol className="t-desc mt-1.5 list-decimal pl-4 space-y-1">
                    <li>Sign in at <a href="https://one.dash.cloudflare.com/" target="_blank" rel="noopener noreferrer" className="link">one.dash.cloudflare.com</a> (not dash.cloudflare.com). Pick a team name the first time.</li>
                    <li>Go to Networks → Connectors → Cloudflare Tunnels → Create a tunnel.</li>
                    <li>Choose Cloudflared, name it (for example dojo) and save.</li>
                    <li>In the install command shown, copy only the long token starting with eyJ, after &quot;service install&quot;.</li>
                  </ol>
                  <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Cloudflare tunnel token (eyJ...)" />
                  <div className="t-label mb-1.5">2. Give it an address</div>
                  <ol className="t-desc mt-1.5 list-decimal pl-4 space-y-1">
                    <li>In your tunnel, open Published application routes → Add a route.</li>
                    <li>Pick a subdomain and your domain. Type HTTP (not HTTPS), URL localhost:3001, then save.</li>
                    <li>Paste the address below.</li>
                  </ol>
                  <input type="text" value={namedUrl} onChange={(e) => setNamedUrl(e.target.value)} placeholder="https://dojo.example.com" />
                  <p className="t-desc mt-1.5">
                    No domain there? <a href="https://dash.cloudflare.com/" target="_blank" rel="noopener noreferrer" className="link">Add one (free)</a> or buy one through Cloudflare (about $8 to $10 a year).
                  </p>
                </div>
              )}

              <Button kind="main" busy={acting} onClick={handleEnable} disabled={acting || (mode === 'named' && !token.trim())}>{mode === 'named' ? 'Connect' : 'Turn on'}</Button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
