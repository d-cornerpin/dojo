// Settings → Security: the switch that lets the Dojo type the saved Mac password into the main
// agent's sudo lines. The switch's state IS the saved login named "mac": no second store, no flag.

import { useState } from 'react';
import * as api from '../../lib/api';
import { useGuardedLoad } from '../../lib/load-guard';

export const SudoCard = () => {
  const logins = useGuardedLoad('credentials', () => api.listCredentials());
  const [editing, setEditing] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mac = (logins.data?.credentials ?? []).find((c) => c.service_name === 'mac');

  const save = async (): Promise<void> => {
    setBusy(true); setError(null);
    const res = mac
      ? await api.updateCredentialApi(mac.id, { credentials: { password } })
      : await api.createCredential({ service_name: 'mac', credentials: { password }, description: 'The Mac password for sudo (set in Settings, Security)' });
    setBusy(false); setPassword(''); // the typed password never stays in the card, whatever the answer was
    if (res.ok) { setEditing(false); logins.reload(); } else setError(res.error);
  };

  const turnOff = async (): Promise<void> => {
    if (!mac) return;
    setBusy(true); setEditing(false); setPassword(''); setError(null);
    const res = await api.deleteCredential(mac.id);
    setBusy(false); if (!res.ok) setError(res.error); logins.reload();
  };

  return (
    <div className="tile space-y-3">
      <div className="scard__title">Let your agent use sudo</div>
      <div className="scard__desc">Off by default. On: your Mac password is saved as the saved login named mac, and the Dojo types it in for your main agent&apos;s sudo lines, so the agent never sees the password. Turning it off deletes that saved login; your agent runs the same either way, and sudo lines with no saved login go on asking for the password as before.</div>
      {logins.status === 'failed' ? (
        <div className="space-y-2">
          <div className="note--warn" role="alert">Could not load your saved logins, so this can&apos;t be shown right now.</div>
          <button className="btn btn--sm" onClick={logins.reload}>Retry</button>
        </div>
      ) : (
        <>
          {/* Ticking off is only an intent to type a password; the switch turns on when the reload shows the login. */}
          <div className="flex items-center justify-between">
            <label htmlFor="sudo-on" className="text-sm text-ui/70">On</label>
            {mac && !editing && <span className="text-xs text-ui/55">Saved</span>}
            {mac && !editing && <button className="btn btn--sm" onClick={() => { setError(null); setEditing(true); }}>Change password</button>}
            <input id="sudo-on" type="checkbox" checked={Boolean(mac)} disabled={logins.status !== 'ready' || busy} onChange={(e) => { if (e.target.checked) { setError(null); setEditing(true); } else void turnOff(); }} />
          </div>
          {editing && (<>
            <div>
              <label className="flabel">Mac password</label>
              <input type="password" autoComplete="new-password" className="finput" value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            <div className="flex gap-2">
              <button className="btn btn--primary" onClick={() => void save()} disabled={busy || !password}>{busy ? 'Saving...' : 'Save'}</button>
              <button className="btn btn--sm" onClick={() => { setEditing(false); setPassword(''); setError(null); }}>Cancel</button>
            </div>
          </>)}
          {error && <div className="note--warn" role="alert">{error}</div>}
        </>
      )}
    </div>
  );
};
