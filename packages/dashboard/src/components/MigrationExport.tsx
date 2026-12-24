import { useState, type FormEvent } from 'react';
import { requestRaw } from '../lib/api';
import { localDateStamp } from '../lib/dates';
import { saveBlobAs } from '../lib/save-file';
import { Button, Dialog, Field, Note } from './ui';

export const MigrationExport = () => {
  const [showModal, setShowModal] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => { setShowModal(false); setPassword(''); setConfirmPassword(''); setError(null); };

  const handleExport = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password.length < 8) {
      setError('Password must be at least 8 characters');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    setExporting(true);

    try {
      // `requestRaw`, not `request`: the body is a ZIP to hand the browser, not an
      // envelope to parse.
      const sent = await requestRaw('/migration/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (!sent.ok) throw new Error(sent.error);
      const res = sent.response;

      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: 'Export failed' }));
        throw new Error(data.error || 'Export failed');
      }

      const blob = await res.blob();
      saveBlobAs(blob, `dojo-export-${localDateStamp()}.zip`);

      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <Button small onClick={() => setShowModal(true)}>Export</Button>

      {showModal && (
        <Dialog title="Export your Dojo" size="wide" locked={exporting} closeOnBackdrop={false} onClose={close}>
          <form onSubmit={handleExport} className="space-y-3">
            <p className="t-desc">
              Saves your whole Dojo to one encrypted file. You need this password to open it on another Mac.
            </p>
            <Field label="Password">
              <input type="password" value={password} disabled={exporting} onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" autoFocus />
            </Field>
            <Field label="Confirm password">
              <input type="password" value={confirmPassword} disabled={exporting} onChange={(e) => setConfirmPassword(e.target.value)} />
            </Field>

            <details>
              <summary className="t-field">What&apos;s included</summary>
              <p className="t-desc mt-1.5">
                Your agents, memory, techniques, settings, and your API keys and account sign-ins (encrypted).
                Logs and downloaded models are left out.
              </p>
            </details>

            {error && <Note kind="error">{error}</Note>}
            {exporting && <p className="t-desc" role="status">Exporting. This can take a while.</p>}

            <div className="flex items-center gap-2 justify-end flex-wrap">
              <Button kind="word" disabled={exporting} onClick={close}>Cancel</Button>
              <Button kind="main" type="submit" busy={exporting} disabled={!password || !confirmPassword}>Export</Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
};
