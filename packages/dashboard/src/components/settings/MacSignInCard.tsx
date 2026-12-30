// Settings → Security: the Mac account the live view signs in with. It is kept only when it is entered here, and never shown again.

import { useState } from 'react';
import * as api from '../../lib/api';
import { useGuardedLoad } from '../../lib/load-guard';
import { InsecurePageNote } from './InsecurePageNote';
import { Button, Field, LoadFailed, Note, Row } from '../ui';

const SIGN_IN = { none: ['', 'Not saved'], saved: ['badge--good', 'Saved'], refused: ['badge--error', 'Refused by the Mac'] };

export const MacSignInCard = () => {
  const screen = useGuardedLoad('screen-share', () => api.getScreenShareStatus());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signIn = screen.data?.macSignIn;

  const keep = async (change: ReturnType<typeof api.saveMacAccount>) => {
    setBusy(true); setError(null);
    const res = await change;
    if (res.ok) await screen.refresh(); else setError(res.error);
    setBusy(false);
  };

  return (
    <div className="card">
      <Row title name="The Mac's sign-in" control={signIn && <span className={`badge ${SIGN_IN[signIn][0]}`}>{SIGN_IN[signIn][1]}</span>} />
      <form className="space-y-3" onSubmit={(e) => {
        e.preventDefault();
        const typed = new FormData(e.currentTarget);
        e.currentTarget.reset();   // what was typed never stays in the card
        void keep(api.saveMacAccount(String(typed.get('user')), String(typed.get('word'))));
      }}>
        <p className="t-desc mt-1.5">
          Enter your Mac account once and the live view opens straight to its desktop. The Dojo keeps it encrypted on this Mac, uses it
          only for this view and never shows it again. The next view you open tries it. Anyone who can log in to this Dojo can then see and control that desktop.
        </p>
        {screen.data?.enabled === false && <p className="t-desc">Not used now: Screen Sharing is off in the Integrations tab.</p>}
        <InsecurePageNote />
        {screen.status === 'failed' && <LoadFailed what="whether a sign-in is saved" error={screen.error} onRetry={screen.reload} />}
        <Field label="Mac user name">
          <input type="text" autoComplete="off" autoCapitalize="none" autoCorrect="off" name="user" required />
        </Field>
        <Field label="Mac password">
          <input type="password" autoComplete="new-password" name="word" required />
        </Field>
        <div className="flex items-center gap-2 flex-wrap">
          <Button kind="main" small type="submit" disabled={busy}>Save</Button>
          {signIn && signIn !== 'none' && <Button small disabled={busy} onClick={() => void keep(api.removeMacAccount())}>Remove</Button>}
        </div>
        {error && <Note kind="error">{error}</Note>}
      </form>
    </div>
  );
};
