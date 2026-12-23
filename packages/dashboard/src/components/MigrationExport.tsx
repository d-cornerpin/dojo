import { useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { requestRaw } from '../lib/api';
import { localDateStamp } from '../lib/dates';
import { saveBlobAs } from '../lib/save-file';
import { ModalShell } from './ModalShell';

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
      <button
        type="button"
        onClick={() => setShowModal(true)}
        className="btn btn--primary"
      >
        Export Dojo
      </button>

      {/* Portaled out of .scards (its columns would trap the modal under other cards), into the
          stage so the theme's modal styles still apply. */}
      {showModal && createPortal(
        <ModalShell
          onClose={() => setShowModal(false)}
          label="Export your Dojo"
          backdropClassName="fixed inset-0 bg-black/60 flex items-center justify-center z-[100] p-4"
          panelClassName="glass-modal-bg rounded-xl p-6 max-w-md w-full"
          closeOnEscape={!exporting}
          closeOnBackdrop={false}
        >
            <h2 className="scard__title">Export your Dojo</h2>
            <p className="scard__desc">
              Saves your whole Dojo to one encrypted file. You need this password to open it on another Mac.
            </p>

            {!exporting ? (
              <form onSubmit={handleExport} className="space-y-3">
                <div>
                  <label className="flabel">Password</label>
                  <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" className="finput" autoFocus />
                </div>
                <div>
                  <label className="flabel">Confirm password</label>
                  <input type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className="finput" />
                </div>

                <button type="button" onClick={() => setShowDetails(!showDetails)} aria-expanded={showDetails} className="link">
                  {showDetails ? '▾' : '▸'} What&apos;s included
                </button>

                {showDetails && (
                  <div className="fhelp">
                    Your agents, memory, techniques, settings, and your API keys and account sign-ins (encrypted).
                    Logs and downloaded models are left out.
                  </div>
                )}

                {error && <p className="note--bad">{error}</p>}

                <div className="srow justify-end flex-wrap">
                  <button type="button" onClick={() => { setShowModal(false); setPassword(''); setConfirmPassword(''); setError(null); }} className="btn">
                    Cancel
                  </button>
                  <button type="submit" disabled={!password || !confirmPassword} className="btn btn--primary">
                    Export
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-3">
                <div className="h-2 bg-ui/[0.12] rounded-full overflow-hidden">
                  <div className="h-full bg-[var(--dojo3-indigo)] rounded-full animate-pulse" style={{ width: '60%' }} />
                </div>
                <p className="fhelp text-center">{stage}</p>
              </div>
            )}
        </ModalShell>,
        document.querySelector('.dojo3-stage') ?? document.body
      )}
    </>
  );
};
