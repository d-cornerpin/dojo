// ── Settings → The Security tab.

import { useState, type FormEvent } from 'react';
import * as api from '../../lib/api';
import { useGuardedLoad } from '../../lib/load-guard';
import { useAuth } from '../../hooks/useAuth';
import { SudoCard } from './SudoCard';
import { Button, Field, Note } from '../ui';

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
    <div className="scards">
    <div className="card space-y-3">
      <div className="t-title mb-1.5">Where your data can leave this Mac</div>
      <div className="t-desc mb-3.5">Read-only. Change these under Providers, Channels, Integrations, Voice, Models or Dojo.</div>
      {exits.status === 'loading' ? (
        <div className="t-desc mt-1.5">Loading...</div>
      ) : exits.status === 'failed' ? (
        <div className="t-desc mb-3.5">The list could not be loaded.</div>
      ) : items.length === 0 ? (
        <div className="t-desc mb-3.5">Nothing leaves this Mac right now.</div>
      ) : (
        <ul className="space-y-1">
          {items.map((e, i) => (
            <li key={i} className="flex flex-wrap items-baseline gap-x-2">
              <span className="t-body min-w-0 break-words">{e.where}</span>
              <span className="t-desc">{e.what}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
    <SudoCard />
    <form onSubmit={handleSubmit} className="card space-y-4">
      <div className="t-title mb-1.5">Change password</div>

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

      {error && (
        <Note kind="error" className="mb-3">
          {error}
        </Note>
      )}

      {success && (
        <Note kind="good" className="mb-3">
          Password changed.
        </Note>
      )}

      <div className="flex items-center gap-2 flex-wrap">
        <Button kind="main" busy={saving} disabled={saving || !currentPassword || !newPassword || !confirmPassword} type="submit">Change password</Button>
        <Button onClick={() => void logout()}>Sign out</Button>
      </div>
    </form>
    </div>
  );
};
