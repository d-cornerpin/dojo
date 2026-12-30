// ── Settings → The Security tab.

import { useState, type FormEvent } from 'react';
import * as api from '../../lib/api';
import { useGuardedLoad } from '../../lib/load-guard';
import { useAuth } from '../../hooks/useAuth';
import { MacSignInCard } from './MacSignInCard';
import { SudoCard } from './SudoCard';
import { Button, Cards, Field, FoldCard, LoadFailed, Loading, Note } from '../ui';

export const SecurityTab = () => {
  const { logout } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [saving, setSaving] = useState(false);
  // The data-exit list is read once on mount: read-only, and changed where each exit is set up.
  const exits = useGuardedLoad<api.DataExit[]>('data-exits', () => api.getDataExits());
  const items = exits.data ?? [];

  const signOut = async () => {
    const refused = await logout();
    if (refused) setError(`You are still signed in. ${refused}`);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setError('New passwords do not match');
      return;
    }
    if (newPassword.length < 8) {
      setError('Password must be at least 8 characters');
      return;
    }

    setSaving(true);
    setError(null);
    setSuccess(false);

    const result = await api.changePassword(currentPassword, newPassword);
    if (result.ok) {
      setSuccess(true);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } else {
      setError(result.error);
    }
    setSaving(false);
  };

  return (
    <Cards>
    <FoldCard
      name="Where your data can leave this Mac"
      needs={exits.status === 'failed' && <LoadFailed what="the list" error={exits.error} onRetry={exits.reload} />}
      closed={exits.status === 'ready' && (
        <p className="t-desc">{`${items.length} place${items.length === 1 ? '' : 's'}`}</p>
      )}
    >
      <div className="space-y-3">
        <div className="t-desc">Read-only. Change these under Providers, Channels, Integrations, Voice, Models or Dojo.</div>
        {exits.status === 'loading' ? (
          <Loading />
        ) : exits.status === 'failed' ? null : (
          <ul className="space-y-2">
            {items.map((e, i) => (
              <li key={i} className="break-words">
                <div className="t-body">{e.where}</div>
                <div className="t-desc">{e.what}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </FoldCard>
    <SudoCard />
    <MacSignInCard />
    <FoldCard
      name="Change password"
      control={<Button small onClick={() => void signOut()}>Sign out</Button>}
      needs={error ? <Note kind="error">{error}</Note> : success && <Note kind="good">Password changed.</Note>}
    >
    <form onSubmit={handleSubmit} className="space-y-4" data-unsaved={!!(currentPassword || newPassword || confirmPassword)}>

      <Field label="Current password">
        <input
          type="password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
        />
      </Field>

      <Field label="New password">
        <input
          type="password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder="At least 8 characters"
        />
      </Field>

      <Field label="Confirm new password">
        <input
          type="password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
        />
      </Field>

      <div className="flex items-center gap-2 flex-wrap">
        <Button kind="main" busy={saving} disabled={saving || !currentPassword || !newPassword || !confirmPassword} type="submit">Change password</Button>
      </div>
    </form>
    </FoldCard>
    </Cards>
  );
};
