// ── Settings → Dojo → the Remote Access card (Cloudflare Tunnel).

import { SETTINGS_CARDS } from '@dojo/shared';
import { copyTextToClipboard } from '../../lib/clipboard';
import { useTunnel } from './useTunnel';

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

  if (loading) return <div className="tile loading-state">Loading...</div>;

  const isActive = status?.status === 'active';
  const isStarting = status?.status === 'starting';

  return (
    <div className="tile space-y-3">
      <div>
        <div className="scard__title">{SETTINGS_CARDS.remoteAccess.title}</div>
        <div className="scard__desc">Reach your Dojo from anywhere, through a Cloudflare tunnel.</div>
      </div>

      {(isActive || isStarting) && (
        <div className="note--warn">
          Your Dojo can be reached from the internet. Use a strong password (Security tab).
        </div>
      )}

      {loadError && (
        <div className="note--warn">
          Could not read the tunnel status: {loadError}{' '}
          <button type="button" className="btn btn--sm" onClick={() => { void load(); }}>Retry</button>
        </div>
      )}

      {actionError && <div className="note--bad">{actionError}</div>}

      {/* only claimed when the status actually ARRIVED */}
      {status && !status.cloudflaredInstalled && (
        <div className="space-y-2">
          <p className="fhelp">cloudflared is not installed.</p>
          <button type="button" onClick={handleInstall} disabled={installing} className="btn btn--primary btn--sm">
            {installing ? 'Installing...' : 'Install cloudflared'}
          </button>
        </div>
      )}

      {status?.cloudflaredInstalled && (
        <>
          {isActive && (
            <div className="space-y-2">
              <div className="srow flex-wrap">
                <span className="pill pill--ok"><i className="dot" />On</span>
                <span className="fhelp">{status.mode === 'named' ? 'Named tunnel' : 'Quick tunnel'}</span>
                <span className="toolbar__spacer" />
                {status.url && <button type="button" className="link" onClick={copyUrl}>Copy</button>}
              </div>
              {status.url && (
                <a href={status.url} target="_blank" rel="noopener noreferrer" className="mono-url block">{status.url}</a>
              )}
              {/* a named tunnel without its URL can be given one without turning it off */}
              {status.mode === 'named' && !status.url && (
                <div>
                  <p className="fhelp">Add the public address you set up in Cloudflare.</p>
                  <div className="srow">
                    <input
                      type="text"
                      value={namedUrl}
                      onChange={(e) => setNamedUrl(e.target.value)}
                      placeholder="https://dojo.example.com"
                      className="finput"
                      style={{ flex: 1, width: 'auto' }}
                    />
                    <button type="button" onClick={handleSaveNamedUrl} disabled={acting || !namedUrl.trim()} className="btn btn--primary btn--sm">
                      Save
                    </button>
                  </div>
                </div>
              )}
              <button type="button" onClick={handleDisable} disabled={acting} className="btn btn--sm btn--danger">
                {acting ? 'Stopping...' : 'Turn off'}
              </button>
            </div>
          )}

          {isStarting && <span className="pill pill--draft"><i className="dot" />Starting</span>}

          {status?.error && <div className="note--bad">{status.error}</div>}

          {!isActive && !isStarting && (
            <div className="space-y-3">
              <div className="space-y-2">
                {([['quick', 'Quick tunnel', 'no account needed'], ['named', 'Named tunnel', 'same address every time']] as const).map(([id, name, hint]) => (
                  <label key={id} className="flex items-center gap-2 cursor-pointer">
                    <input type="radio" name="tunnel-mode" checked={mode === id} onChange={() => setMode(id)} className="w-4 h-4" />
                    <span className="text-xs">{name} <span className="fhelp">({hint})</span></span>
                  </label>
                ))}
              </div>

              {mode === 'quick' && <p className="fhelp">A random address that changes at every restart.</p>}

              {mode === 'named' && (
                <div className="space-y-2">
                  <p className="fhelp">
                    Needs a free Cloudflare account and a domain on it.{' '}
                    <a href="https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/get-started/create-remote-tunnel/" target="_blank" rel="noopener noreferrer" className="link">Cloudflare guide →</a>
                  </p>
                  <div className="flabel">1. Get the token</div>
                  <ol className="fhelp list-decimal pl-4 space-y-1">
                    <li>Sign in at <a href="https://one.dash.cloudflare.com/" target="_blank" rel="noopener noreferrer" className="link">one.dash.cloudflare.com</a> (not dash.cloudflare.com). Pick a team name the first time.</li>
                    <li>Go to Networks → Connectors → Cloudflare Tunnels → Create a tunnel.</li>
                    <li>Choose Cloudflared, name it (for example dojo) and save.</li>
                    <li>In the install command shown, copy only the long token starting with eyJ, after &quot;service install&quot;.</li>
                  </ol>
                  <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Cloudflare tunnel token (eyJ...)" className="finput" />
                  <div className="flabel">2. Give it an address</div>
                  <ol className="fhelp list-decimal pl-4 space-y-1">
                    <li>In your tunnel, open Published application routes → Add a route.</li>
                    <li>Pick a subdomain and your domain. Type HTTP (not HTTPS), URL localhost:3001, then save.</li>
                    <li>Paste the address below.</li>
                  </ol>
                  <input type="text" value={namedUrl} onChange={(e) => setNamedUrl(e.target.value)} placeholder="https://dojo.example.com" className="finput" />
                  <p className="fhelp">
                    No domain there? <a href="https://dash.cloudflare.com/" target="_blank" rel="noopener noreferrer" className="link">Add one (free)</a> or buy one through Cloudflare (about $8 to $10 a year).
                  </p>
                </div>
              )}

              <button type="button" onClick={handleEnable} disabled={acting || (mode === 'named' && !token.trim())} className="btn btn--primary">
                {acting ? 'Connecting...' : mode === 'named' ? 'Connect' : 'Turn on'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
