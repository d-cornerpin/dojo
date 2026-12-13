// ── Settings → The Security tab.

import { useEffect, useState, type FormEvent } from 'react';
import * as api from '../../lib/api';
import { useAuth } from '../../hooks/useAuth';

export const SecurityTab = () => {
  const { logout } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [saving, setSaving] = useState(false);
  // The data-exit list is read once on mount: read-only, and changed where each exit is set up.
  const [exits, setExits] = useState<{ failed: boolean; items: api.DataExit[] }>({ failed: false, items: [] });
  useEffect(() => {
    let live = true;
    void api.getDataExits().then((r) => {
      if (live) setExits(r.ok ? { failed: false, items: r.data } : { failed: true, items: [] });
    });
    return () => { live = false; };
  }, []);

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
      <div className="scard__desc">Read-only. Change each one where it is set up in Settings: Providers, Channels, Integrations, Voice, Models, and the Dojo tab (Remote Access, Search).</div>
      {exits.failed ? (
        <div className="scard__desc" style={{ marginBottom: 0 }}>The list could not be loaded.</div>
      ) : exits.items.length === 0 ? (
        <div className="scard__desc" style={{ marginBottom: 0 }}>Nothing leaves this Mac right now.</div>
      ) : (
        <ul className="space-y-1">
          {exits.items.map((e, i) => (
            <li key={i} className="srow">
              <span className="font-mono text-sm">{e.where}</span>
              <span className="text-xs">{e.what}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
    <form onSubmit={handleSubmit} className="tile space-y-4 max-w-4xl">
      <div className="scard__title">Change Password</div>

      <div>
        <label className="flabel">Current Password</label>
        <input
          type="password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          className="finput"
        />
      </div>

      <div>
        <label className="flabel">New Password</label>
        <input
          type="password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder="At least 8 characters"
          className="finput"
        />
      </div>

      <div>
        <label className="flabel">Confirm New Password</label>
        <input
          type="password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          className="finput"
        />
      </div>

      {error && (
        <div className="note--warn" style={{ textTransform: 'none', letterSpacing: 'normal' }}>
          {error}
        </div>
      )}

      {success && (
        <div className="note--warn" style={{ textTransform: 'none', letterSpacing: 'normal' }}>
          Password changed successfully!
        </div>
      )}

      <button
        type="submit"
        disabled={saving || !currentPassword || !newPassword || !confirmPassword}
        className="btn btn--primary"
      >
        {saving ? 'Changing...' : 'Change Password'}
      </button>
      <button type="button" className="btn" onClick={() => void logout()}>Sign out</button>
    </form>
    </div>
  );
};
