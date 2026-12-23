import { useState, useEffect, useRef } from 'react';
import * as api from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { useToast } from '../hooks/useToast';
import { formatDateShort } from '../lib/dates';
import { LoadFailedTile } from './LoadFailedTile';
import { githubCardState, connectLabel, describeScope, connectedAs, scopeRequestSentence,
  problemText, CONNECT_FAILED_FALLBACK, CONNECT_REFUSED_FALLBACK } from '../lib/github-card';

// Settings > Integrations > GitHub: the agent files problem reports as issues, as you (device-code sign-in).
// Every fact shown is one the server stored; the rules about the connection are in lib/github-card.ts.
// The title `GitHub` is what `?section=` links match.

export const GitHubSettings = () => {
  const [status, setStatus] = useState<api.GithubStatus | null>(null);
  const [busy, setBusy] = useState(false);
  // The last sign-in that did not finish; cleared when a new attempt starts.
  const [problem, setProblem] = useState<string | null>(null);
  const toast = useToast();
  const { subscribe } = useWebSocket();
  const loadedRef = useRef(false);

  // Refetch on every event; only the newest answer is applied.
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadSeq = useRef(0);
  const loadStatus = async () => {
    const seq = ++loadSeq.current;
    const result = await api.getGithubStatus();
    if (seq !== loadSeq.current) return;
    if (result.ok) { setLoadError(null); setStatus(result.data); } else setLoadError(result.error);
  };

  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    loadStatus();
  }, []);

  useEffect(() => {
    const unsubs = [
      subscribe('github:device_code', () => { setProblem(null); loadStatus(); }),
      subscribe('github:connected', (msg: unknown) => {
        const m = msg as { login?: string | null };
        setProblem(null);
        toast.info(`GitHub connected${m.login ? ` as ${m.login}` : ''}.`);
        loadStatus();
      }),
      subscribe('github:connect_failed', (msg: unknown) => {
        const m = msg as { error?: string };
        setProblem(problemText(m.error, CONNECT_FAILED_FALLBACK));
        loadStatus();
      }),
      subscribe('github:disconnected', () => { setProblem(null); loadStatus(); }),
    ];
    return () => { unsubs.forEach(u => u()); };
  }, [subscribe, toast]);

  const handleConnect = async () => {
    setBusy(true);
    setProblem(null);
    const result = await api.connectGithub();
    setBusy(false);
    // A refusal is a sentence; show it.
    if (!result.ok) setProblem(problemText(result.error, CONNECT_REFUSED_FALLBACK));
    loadStatus();
  };

  const handleCancel = async () => {
    setBusy(true);
    const result = await api.cancelGithubConnect();
    setBusy(false);
    setProblem(result.ok ? null : problemText(result.error, CONNECT_REFUSED_FALLBACK));
    loadStatus();
  };

  const handleDisconnect = async () => {
    setBusy(true);
    const result = await api.disconnectGithub();
    setBusy(false);
    if (!result.ok) {
      toast.error(`Disconnect failed: ${result.error}`);
      return;
    }
    toast.info('GitHub disconnected.');
    loadStatus();
  };

  // The title renders even while loading, so the agent's deep-link can find the card.
  if (!status) {
    if (loadError) return <LoadFailedTile title="GitHub" message="Could not load GitHub status" error={loadError} onRetry={loadStatus} />;
    return (
      <div className="tile">
        <h3 className="scard__title">GitHub</h3>
        <p className="fhelp">Loading...</p>
      </div>
    );
  }

  const state = githubCardState(status);

  return (
    <div className="tile space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="scard__title">GitHub</h3>
        {state === 'connected' && <span className="pill pill--ok"><i className="dot" />{connectedAs(status.login)}</span>}
      </div>

      {problem && <div className="note--warn">{problem}</div>}

      {state === 'unconfigured' && (
        <p className="fhelp">
          GitHub isn&apos;t set up on this Mac yet. Problem reports are saved as a file you can paste into an issue.
        </p>
      )}

      {state === 'disconnected' && (
        <>
          {status.reauthRequired && (
            <div className="note--warn">
              Your GitHub connection stopped working{status.login ? ` (${status.login})` : ''}. Reports are saved
              as a file until you reconnect.
            </div>
          )}
          <p className="scard__desc">Your agent files problem reports on the Dojo&apos;s public tracker, as you.</p>
          <p className="fhelp">{scopeRequestSentence()}</p>
          <button className="btn btn--primary btn--sm" onClick={handleConnect} disabled={busy}>
            {connectLabel(status)}
          </button>
        </>
      )}

      {state === 'connecting' && (
        <>
          <p className="fhelp">Open this page and type the code. This updates on its own.</p>
          <div className="font-mono text-2xl tracking-widest text-ink select-all">
            {status.userCode}
          </div>
          <a
            href={status.verificationUri ?? undefined} target="_blank" rel="noopener noreferrer"
            className="link break-all"
          >{status.verificationUri}</a>
          <div>
            <button className="btn btn--sm" onClick={handleCancel} disabled={busy}>Cancel</button>
          </div>
        </>
      )}

      {state === 'connected' && (
        <>
          <p className="fhelp">{describeScope(status.scope)}</p>
          {status.lastOkAt && (
            <p className="fhelp">Last successful post {formatDateShort(status.lastOkAt)}</p>
          )}
          {status.lastError && <div className="note--warn">{status.lastError}</div>}
          <div>
            <button className="btn btn--sm btn--danger" onClick={handleDisconnect} disabled={busy}>
              Disconnect
            </button>
          </div>
        </>
      )}
    </div>
  );
};
