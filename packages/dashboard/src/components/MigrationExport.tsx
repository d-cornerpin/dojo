import { useState, type FormEvent } from 'react';
import { requestRaw } from '../lib/api';
import { localDateStamp } from '../lib/dates';
import { saveBlobAs } from '../lib/save-file';
import { Button, Dialog, Field, Note, Icon } from './ui';

export const MigrationExport = () => {
  const [showModal, setShowModal] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [exporting, setExporting] = useState(false);
  const [stage, setStage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);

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
    setStage('Exporting...');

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

      setShowModal(false);
      setPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <Button kind="main" onClick={() => setShowModal(true)}>
        Export Dojo
      </Button>

      {showModal && (
        <Dialog title="Export your Dojo" size="wide" locked={exporting} closeOnBackdrop={false} onClose={() => setShowModal(false)}>
            <p className="t-desc mb-3.5">
              Saves your whole Dojo to one encrypted file. You need this password to open it on another Mac.
            </p>

            {!exporting ? (
              <form onSubmit={handleExport} className="space-y-3">
                <Field label="Password">
                  <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" autoFocus />
                </Field>
                <Field label="Confirm password">
                  <input type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
                </Field>

                <button type="button" onClick={() => setShowDetails(!showDetails)} aria-expanded={showDetails} className="link">
                  What&apos;s included <Icon name={showDetails ? 'down' : 'right'} small />
                </button>

                {showDetails && (
                  <div className="t-desc mt-1.5">
                    Your agents, memory, techniques, settings, and your API keys and account sign-ins (encrypted).
                    Logs and downloaded models are left out.
                  </div>
                )}

                {error && <Note kind="error" className="mb-3">{error}</Note>}

                <div className="flex items-center gap-2 justify-end flex-wrap">
                  <Button onClick={() => { setShowModal(false); setPassword(''); setConfirmPassword(''); setError(null); }}>
                    Cancel
                  </Button>
                  <Button kind="main" disabled={!password || !confirmPassword} type="submit">
                    Export
                  </Button>
                </div>
              </form>
            ) : (
              <div className="space-y-3">
                <div className="h-2 bg-tint-2 round overflow-hidden">
                  <div className="h-full bg-busy-ink round animate-pulse" style={{ width: '60%' }} />
                </div>
                <p className="t-desc mt-1.5 text-center">{stage}</p>
              </div>
            )}
        </Dialog>
      )}
    </>
  );
};
