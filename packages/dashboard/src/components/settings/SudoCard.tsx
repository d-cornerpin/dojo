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
  const [check, setCheck] = useState<{ works?: boolean; unchecked?: string }>({}); // of a save made on this visit
  const mac = (logins.data?.credentials ?? []).find((c) => c.service_name === 'mac');

  const save = async (): Promise<void> => {
    setBusy(true); setError(null);
    const res = mac
      ? await api.updateCredentialApi(mac.id, { credentials: { password } })
      : await api.createCredential({ service_name: 'mac', credentials: { password }, description: 'The Mac password for sudo (set in Settings, Security)' });
    setPassword(''); // the typed password never stays in the card, whatever the answer was
    // The list is read again quietly, so the tick stays where it is until the new answer is in.
    if (res.ok) { setCheck(res.data); setEditing(false); await logins.refresh(); } else setError(res.error);
    setBusy(false);
  };

  const turnOff = async (): Promise<void> => {
    if (!mac) return;
    setBusy(true); setEditing(false); setPassword(''); setError(null);
    const res = await api.deleteCredential(mac.id);
    if (!res.ok) setError(res.error);
    await logins.refresh(); setBusy(false);
  };

  return (
    <div className="tile space-y-3">
      <div className="scard__title">Let your agent use sudo</div>
      <div className="scard__desc">Off by default. On: your Mac password is saved as the login named mac and typed into your main agent&apos;s sudo commands, so the agent never sees it. Turning it off deletes that login. Your agent runs the same either way; sudo then asks for the password.</div>
      {logins.status === 'failed' ? (
        <div className="space-y-2">
          <div className="note--bad" role="alert">Could not load your saved logins, so this can&apos;t be shown right now.</div>
          <button type="button" className="btn btn--sm" onClick={logins.reload}>Retry</button>
        </div>
      ) : (
        <>
          {/* Ticking is only an intent to type a password; the switch shows on once the reload has the login. */}
          <div className="srow flex-wrap justify-between">
            <label htmlFor="sudo-on" className="text-sm">On</label>
            {mac && !editing && !check.unchecked && <span className="pill pill--ok">{check.works ? 'Works' : 'Saved'}</span>}
            {mac && !editing && <button className="btn btn--sm" onClick={() => { setError(null); setEditing(true); }}>Change password</button>}
            <input id="sudo-on" type="checkbox" checked={Boolean(mac)} disabled={logins.status !== 'ready' || busy} onChange={(e) => { if (e.target.checked) { setError(null); setEditing(true); } else void turnOff(); }} />
          </div>
          {mac && !editing && check.unchecked && <div className="scard__desc">{check.unchecked}</div>}
          {editing && (<>
            <div>
              <label className="flabel">Mac password</label>
              <input type="password" autoComplete="new-password" className="finput" value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            <div className="srow flex-wrap">
              <button className="btn btn--sm" onClick={() => { setEditing(false); setPassword(''); setError(null); }}>Cancel</button>
              <button className="btn btn--primary btn--sm" onClick={() => void save()} disabled={busy || !password}>{busy ? 'Saving...' : 'Save'}</button>
            </div>
          </>)}
          {error && <div className="note--bad" role="alert">{error}</div>}
        </>
      )}
    </div>
  );
};
