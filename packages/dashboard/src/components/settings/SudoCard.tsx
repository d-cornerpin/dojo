// Settings → Security: the switch that lets the Dojo type the saved Mac password into sudo lines of the main
// agent and of a helper let use saved logins. The switch IS the saved login "mac": no second store, no flag.

import { useState } from 'react';
import * as api from '../../lib/api';
import { useGuardedLoad } from '../../lib/load-guard';
import { Button, Field, Note, Row, Switch } from '../ui';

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
    <div className="card">
      <Row title name="Let your agent use sudo" control={logins.status !== 'failed' && (
        // Ticking is only an intent to type a password; the switch shows on once the reload has the login.
        <Switch label="Let your agent use sudo" on={Boolean(mac)} disabled={logins.status !== 'ready' || busy} onChange={(on) => { if (on) { setError(null); setEditing(true); } else void turnOff(); }} />
      )} />
      <div className="space-y-3">
      <div className="t-desc mt-1.5">Off by default. On: your Mac password is saved as the login named mac and typed into the sudo commands of your main agent, and of a helper you let use saved logins, so the agent never sees it. Turning it off deletes that login. Your agent runs the same either way; sudo then asks for the password.</div>
      {logins.status === 'failed' ? (
        <div className="space-y-2">
          <Note kind="error">Could not load your saved logins, so this can&apos;t be shown right now.</Note>
          <Button small onClick={logins.reload}>Retry</Button>
        </div>
      ) : (
        <>
          {mac && !editing && (
            <div className="flex items-center gap-2 flex-wrap">
              {!check.unchecked && <span className="badge badge--good">{check.works ? 'Works' : 'Saved'}</span>}
              <Button small onClick={() => { setError(null); setEditing(true); }}>Change password</Button>
            </div>
          )}
          {mac && !editing && check.unchecked && <div className="t-desc">{check.unchecked}</div>}
          {editing && (<>
            <Field label="Mac password">
              <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <div className="flex items-center gap-2 flex-wrap">
              <Button small onClick={() => { setEditing(false); setPassword(''); setError(null); }}>Cancel</Button>
              <Button kind="main" small busy={busy} onClick={() => void save()} disabled={busy || !password}>Save</Button>
            </div>
          </>)}
          {error && <Note kind="error">{error}</Note>}
        </>
      )}
      </div>
    </div>
  );
};
