// ── Settings → The Security tab.

import { useState, type FormEvent } from 'react';
import * as api from '../../lib/api';
import { useGuardedLoad } from '../../lib/load-guard';
import { useAuth } from '../../hooks/useAuth';
import { SudoCard } from './SudoCard';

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
    <div className="tile space-y-3">
      <div className="scard__title">Where your data can leave this Mac</div>
      <div className="scard__desc">Read-only. Change these under Providers, Channels, Integrations, Voice, Models or Dojo.</div>
      {exits.status === 'loading' ? (
        <div className="fhelp">Loading...</div>
      ) : exits.status === 'failed' ? (
        <div className="scard__desc">The list could not be loaded.</div>
      ) : items.length === 0 ? (
        <div className="scard__desc">Nothing leaves this Mac right now.</div>
      ) : (
        <ul className="space-y-1">
          {items.map((e, i) => (
            <li key={i} className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-mono text-sm min-w-0 break-all">{e.where}</span>
              <span className="text-xs">{e.what}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
    <SudoCard />
    <form onSubmit={handleSubmit} className="tile space-y-4">
      <div className="scard__title">Change password</div>

      <div>
        <label className="flabel">Current password</label>
        <input
          type="password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          className="finput"
        />
      </div>

      <div>
        <label className="flabel">New password</label>
        <input
          type="password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder="At least 8 characters"
          className="finput"
        />
      </div>

      <div>
        <label className="flabel">Confirm new password</label>
        <input
          type="password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          className="finput"
        />
      </div>

      {error && (
        <div className="note--bad">
          {error}
        </div>
      )}

      {success && (
        <div className="note--ok">
          Password changed.
        </div>
      )}

      <div className="srow flex-wrap">
        <button type="submit" disabled={saving || !currentPassword || !newPassword || !confirmPassword} className="btn btn--primary">
          {saving ? 'Saving...' : 'Change password'}
        </button>
        <button type="button" className="btn" onClick={() => void logout()}>Sign out</button>
      </div>
    </form>
    </div>
  );
};
