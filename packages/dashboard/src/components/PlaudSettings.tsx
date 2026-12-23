import { useState, useEffect, useRef } from 'react';
import * as api from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { useToast } from '../hooks/useToast';
import { formatDateShort } from '../lib/dates';
import { LoadFailedTile } from './LoadFailedTile';

// Plaud: one account per Dojo. The sign-in may open a browser on the Mac, so the card says where it finishes and
// keeps the link for another device. An expired login (`reauthRequired`) never shows as Connected.

// The signed-out / login-expired part of the card.
const PlaudDisconnectedPanel = ({ status, onConnect }: { status: api.PlaudStatus; onConnect: () => void }) => (
    <>
      {status.reauthRequired && (
        <div className="note--warn">
          Your Plaud login has expired{status.email ? ` (${status.email})` : ''}. Your agents can&apos;t reach your
          recordings until you reconnect.
        </div>
      )}
      <button type="button" onClick={onConnect} className="btn btn--primary btn--sm">
        {status.reauthRequired ? 'Reconnect Plaud' : 'Connect Plaud'}
      </button>
      <p className="fhelp">
        The sign-in finishes on the Mac that runs the Dojo. On another device, use the link that appears.
      </p>
      <p className="fhelp">
        No Plaud account?{' '}
        <a href="https://www.plaud.ai/" target="_blank" rel="noopener noreferrer" className="link">Sign up at plaud.ai ↗</a>
      </p>
    </>
);

export const PlaudSettings = () => {
  const [status, setStatus] = useState<api.PlaudStatus | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const toast = useToast();
  const { subscribe } = useWebSocket();
  const loadedRef = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Only the newest status answer is applied: an older, slower one must not undo a newer one.
  const loadSeq = useRef(0);

  const loadStatus = async () => {
    const seq = ++loadSeq.current;
    const result = await api.getPlaudStatus();
    if (seq !== loadSeq.current) return;
    if (!result.ok) { setLoadError(result.error); return; }
    if (result.ok) {
      setLoadError(null);
      setStatus(result.data);
      if (result.data.loginInProgress && result.data.loginUrl) {
        setAuthUrl(result.data.loginUrl);
        setConnecting(true);
      }
    }
  };

  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    loadStatus();
  }, []);

  useEffect(() => {
    const unsubUrl = subscribe('plaud:auth_url', (msg: unknown) => {
      const m = msg as { url?: string };
      if (m.url) setAuthUrl(m.url);
    });
    const unsubConnected = subscribe('plaud:connected', (msg: unknown) => {
      const m = msg as { email?: string };
      setConnecting(false);
      setAuthUrl(null);
      toast.info(`Plaud connected${m.email ? ` as ${m.email}` : ''}.`);
      loadStatus();
    });
    const unsubFailed = subscribe('plaud:login_failed', (msg: unknown) => {
      const m = msg as { error?: string };
      setConnecting(false);
      setAuthUrl(null);
      toast.error(`Plaud connection failed: ${m.error ?? 'unknown error'}`);
      loadStatus();
    });
    const unsubDisconnected = subscribe('plaud:disconnected', () => {
      setAuthUrl(null);
      loadStatus();
    });
    return () => {
      unsubUrl();
      unsubConnected();
      unsubFailed();
      unsubDisconnected();
    };
  }, [subscribe, toast]);

  const handleConnect = async () => {
    setConnecting(true);
    setAuthUrl(null);
    const result = await api.connectPlaud();
    if (!result.ok) {
      setConnecting(false);
      toast.error(`Connect failed: ${result.error}`);
      return;
    }
    if (result.data?.status === 'already_in_progress') {
      toast.info('A Plaud login is already in progress.');
      loadStatus();
    }
    // Otherwise the WebSocket events (plaud:auth_url, plaud:connected,
    // plaud:login_failed) finish the job.
  };

  const handleCancel = async () => {
    const result = await api.cancelPlaudConnect();
    if (!result.ok) {
      // The sign-in is still running on the box: keep showing it.
      toast.error(`Cancel failed: ${result.error}`);
      loadStatus();
      return;
    }
    setConnecting(false);
    setAuthUrl(null);
    toast.info('Plaud connect cancelled.');
    loadStatus();
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    const result = await api.disconnectPlaud();
    setDisconnecting(false);
    if (!result.ok) {
      toast.error(`Disconnect failed: ${result.error}`);
      return;
    }
    toast.info('Plaud disconnected.');
    loadStatus();
  };

  if (!status) {
    if (loadError) return <LoadFailedTile title="Plaud" message="Could not load Plaud status" error={loadError} onRetry={loadStatus} />;
    return (
      <div className="tile">
        <h3 className="scard__title">Plaud</h3>
        <p className="fhelp">Loading...</p>
      </div>
    );
  }

  return (
    <div className="tile space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="scard__title">Plaud</h3>
        {status.connected && <span className="pill pill--ok"><i className="dot" />Connected</span>}
        {status.reauthRequired && !connecting && <span className="badge badge--sensei">Login expired</span>}
      </div>
      <p className="scard__desc">Lets your agents read your Plaud recordings, transcripts and summaries.</p>

      {!status.connected && !connecting && (
        <PlaudDisconnectedPanel status={status} onConnect={handleConnect} />
      )}

      {connecting && (
        <div className="space-y-2">
          {authUrl ? (
            <>
              <div className="note--info">
                <p>Open this link to sign in to Plaud:</p>
                <a href={authUrl} target="_blank" rel="noreferrer" className="underline break-all">{authUrl}</a>
                <p className="mt-2">A browser may already be open on the Mac; signing in there works too.</p>
              </div>
              <button type="button" onClick={handleCancel} className="btn btn--sm">Cancel</button>
            </>
          ) : (
            <p className="fhelp">Starting Plaud login...</p>
          )}
        </div>
      )}

      {status.connected && !connecting && (
        <>
          <div className="text-sm text-ink break-words">
            Connected as <span className="font-medium">{status.email ?? '(unknown email)'}</span>
            {status.connectedAt && <span className="fhelp ml-2">since {formatDateShort(status.connectedAt)}</span>}
          </div>
          <button type="button" onClick={handleDisconnect} disabled={disconnecting} className="btn btn--sm btn--danger">
            {disconnecting ? 'Disconnecting...' : 'Disconnect'}
          </button>
        </>
      )}
    </div>
  );
};
