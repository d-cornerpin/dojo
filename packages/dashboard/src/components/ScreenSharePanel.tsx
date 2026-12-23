import { useEffect, useState } from 'react';
import * as api from '../lib/api';
import { Button, Loading, Note } from './ui';

// Settings > Integrations > Screen Sharing. Off by default. Turning it on keeps an existing macOS Screen
// Sharing setup, or sets one up with an admin prompt on the Mac. The Dojo stores no password.

export const ScreenShareSettings = () => {
  const [status, setStatus] = useState<api.ScreenShareStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    const res = await api.getScreenShareStatus();
    if (res.ok) setStatus(res.data);
    setLoading(false);
  };

  useEffect(() => { void refresh(); }, []);

  const onEnable = async () => {
    setBusy(true); setError(null);
    const res = await api.enableScreenShare();
    if (res.ok) {
      setStatus(res.data.status);
      if (res.data.state === 'error') setError(res.data.error ?? 'Something went wrong.');
    } else {
      setError('Enable failed.');
    }
    setBusy(false);
  };

  const onDisable = async () => {
    setBusy(true); setError(null);
    const res = await api.disableScreenShare();
    if (res.ok) {
      setStatus(res.data.status);
      if (!res.data.success && res.data.error) setError(res.data.error);
    } else {
      setError('Disable failed.');
    }
    setBusy(false);
  };

  if (loading) return <Loading className="card" />;

  const enabled = status?.enabled ?? false;

  return (
    <div className="card space-y-4">
      <div>
        <div className="t-title mb-1.5">Screen Sharing</div>
        <div className="t-desc mb-3.5">See and control this Mac's screen from anywhere when your agent needs you.</div>
        <p className="t-desc mt-1.5">
          To connect, type the password set in System Settings &gt; General &gt; Sharing &gt; Screen Sharing (i) &gt;
          Computer Settings &gt; "VNC viewers may control screen with password". The Dojo never stores it.
        </p>
      </div>

      {error && (
        <Note kind="warn" className="mb-3">{error}</Note>
      )}

      {status?.restartStrands && (
        <Note kind="warn" className="mb-3">
          If this Mac restarts while you are away, it stops at the login window (FileVault is on or automatic login
          is off). The Dojo and Screen Sharing stay off until someone logs in there.
        </Note>
      )}

      {enabled ? (
        <div className="well round-l p-3 space-y-2">
          <div className="tech__head">
            <span className="badge badge--good">Enabled</span>
            <span className="t-desc">{status?.managedByDojo ? 'Set up by the Dojo' : 'Was already on'}</span>
            <span className="toolbar__spacer" />
            <span className="t-desc">{status?.running ? 'Running' : 'Not running'}</span>
          </div>
          <Button small busy={busy} onClick={onDisable}>Disable</Button>
        </div>
      ) : (
        <div className="well round-l p-3 space-y-2">
          <p className="t-desc mt-1.5">
            This turns on macOS Screen Sharing. Be at this Mac to approve the admin prompt (and maybe a Privacy
            request), and set the password above.
          </p>
          <Button kind="main" small busy={busy} onClick={onEnable}>Enable</Button>
        </div>
      )}
    </div>
  );
};
