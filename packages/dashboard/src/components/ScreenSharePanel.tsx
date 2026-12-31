import { useEffect, useState } from 'react';
import * as api from '../lib/api';
import { Button, Dots, LoadFailed, Loading, Note, Switch } from './ui';

// Settings > Integrations > Screen Sharing. Off by default. Turning it on keeps an existing macOS Screen
// Sharing setup, or sets one up with an admin prompt on the Mac. The Mac's sign-in is kept in the Security tab.

export const ScreenShareSettings = () => {
  const [status, setStatus] = useState<api.ScreenShareStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = async () => {
    const res = await api.getScreenShareStatus();
    if (res.ok) setStatus(res.data);
    setLoadError(res.ok ? null : res.error);
    setLoading(false);
  };

  useEffect(() => { void refresh(); }, []);

  const onForgetPassword = async () => {
    setError(null);
    const res = await api.forgetVncPassword();
    if (res.ok) await refresh(); else setError(res.error);
  };

  const onEnable = async () => {
    setBusy(true); setError(null);
    const res = await api.enableScreenShare();
    if (res.ok) {
      setStatus(res.data.status);
      if (res.data.state === 'error') setError(res.data.error ?? 'Something went wrong.');
    } else {
      setError(res.error);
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
      setError(res.error);
    }
    setBusy(false);
  };

  if (loading) return <Loading className="card" />;

  if (loadError) {
    return <div className="card"><LoadFailed what="Screen Sharing status" error={loadError} onRetry={() => void refresh()} /></div>;
  }

  const enabled = status?.enabled ?? false;

  return (
    <div className="card space-y-3">
      <div>
        <div className="flex items-center gap-3">
          <h3 className="t-title flex-1">Screen Sharing</h3>
          {busy && <Dots />}
          <Switch label="Screen Sharing" on={enabled} disabled={busy} onChange={(on) => { void (on ? onEnable() : onDisable()); }} />
        </div>
        <p className="t-desc mt-1">See and control this Mac's screen from anywhere when your agent needs you. While an agent works on the screen, it opens beside the chat by itself.</p>
      </div>

      {enabled && (
        <div className="flex items-center gap-2">
          <span className={`dot ${status?.running ? '' : 'dot--off'}`} aria-hidden="true" />
          <span className="t-body">{status?.running ? 'Running' : 'Not running'}</span>
          <span className="t-desc ml-auto">{status?.managedByDojo ? 'Set up by the Dojo' : 'Was already on'}</span>
        </div>
      )}

      {status?.vncPasswordKept && (
        <div className="flex items-center gap-2">
          <span className="t-desc">The Dojo keeps the screen-sharing password entered in the live view.</span>
          <Button kind="word" small className="ml-auto" onClick={() => void onForgetPassword()}>Remove</Button>
        </div>
      )}

      {error && <Note kind="warn">{error}</Note>}

      {status?.restartStrands && (
        <Note kind="warn">
          If this Mac restarts while you are away, it stops at the login window (FileVault is on or automatic login
          is off). The Dojo and Screen Sharing stay off until someone logs in there.
        </Note>
      )}

      {!enabled && (
        <p className="t-desc">Be at this Mac when you turn it on: macOS asks for an admin approval (and maybe a Privacy request).</p>
      )}
      <p className="t-desc">
        Save the Mac's sign-in in the Security tab and the live view opens straight to its desktop. Without it, connect with the password set in System Settings &gt; General &gt; Sharing &gt; Screen Sharing (i) &gt;
        Computer Settings &gt; "VNC viewers may control screen with password".
      </p>
    </div>
  );
};
