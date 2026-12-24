/**
 * Shown the FIRST time the user toggles voice mode if the models the saved
 * engines need (the server's `missing` list) aren't on disk.
 *
 *   - Lists what needs to download and the total size.
 *   - Refuses if free disk space is under 2 GB; Escape and the x leave or minimize.
 *   - Kicks off the install via /api/voice/models/:kind/:id.
 *   - Progress bars driven by voice:model_download WS broadcasts.
 *   - "Run in background" hides the modal but lets the install keep going.
 *   - On all-complete, auto-dismisses and signals the parent to start voice.
 */

import { noteVoiceInstallFailure } from '../lib/voice-install-failures';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useUnmountSignal } from '../lib/use-unmount-signal';
import * as api from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { formatBytes } from './settings/voice-options';
import { Button, Dialog, Icon, LoadFailed, Loading, Note, stageRoot } from './ui';

interface VoiceFirstRunModalProps {
  /** Called when all required models are installed (or user dismisses). */
  onComplete: () => void;
  /** Called when the user cancels the setup without installing. */
  onCancel: () => void;
}

const MIN_FREE_GB = 2;

export const VoiceFirstRunModal = ({ onComplete, onCancel }: VoiceFirstRunModalProps) => {
  const ws = useWebSocket();
  const [models, setModels] = useState<api.VoiceModelsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloads, setDownloads] = useState<Record<string, { downloaded: number; total: number }>>({});
  const [minimized, setMinimized] = useState(false);
  const [loadTry, setLoadTry] = useState(0);
  const closeSignal = useUnmountSignal();

  // Load model status on mount and on Retry.
  useEffect(() => {
    let cancelled = false;
    void api.getVoiceModels().then((res) => {
      if (cancelled) return;
      setError(null);
      if (res.ok) setModels(res.data);
      else setError(res.error);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [loadTry]);

  // Subscribe to download progress broadcasts.
  useEffect(() => {
    const unsub = ws.subscribe('voice:model_download', (event) => {
      if (event.type !== 'voice:model_download') return;
      const { kind, modelId, bytesDownloaded, bytesTotal } = event.data;
      setDownloads((prev) => ({
        ...prev,
        [`${kind}/${modelId}`]: { downloaded: bytesDownloaded, total: bytesTotal },
      }));
    });
    return unsub;
  }, [ws]);

  // Surface a failed download/install: otherwise the bar and "Downloading"
  // state stay stuck (auto-close only fires on all-complete). Clear and report.
  useEffect(() => {
    const unsub = ws.subscribe('voice:model_install_error', (event) => {
      if (event.type !== 'voice:model_install_error') return;
      const { kind, modelId, error: reason } = event.data;
      noteVoiceInstallFailure(kind, modelId, reason);
      setError(`${kind} download failed: ${reason}`);
      setInstalling(false);
      setDownloads((prev) => {
        const next = { ...prev };
        delete next[`${kind}/${modelId}`];
        return next;
      });
    });
    return unsub;
  }, [ws]);

  // What needs to download: the server's list for the saved engines, as read when the panel opened.
  const missing = models?.missing ?? null;

  // Auto-close once all required items finished downloading.
  useEffect(() => {
    if (!installing || !missing || missing.length === 0) return;
    const allDone = missing.every((m) => {
      const dl = downloads[`${m.kind}/${m.id}`];
      return dl && dl.total > 0 && dl.downloaded >= dl.total;
    });
    if (allDone) {
      // Small delay so the final 100% bar is visible.
      setTimeout(() => onComplete(), 800);
    }
  }, [installing, missing, downloads, onComplete]);

  const totalBytes = useMemo(
    () => (missing ?? []).reduce((s, m) => s + (m.approxBytes ?? 0), 0),
    [missing],
  );

  const freeGb = models && models.freeDiskMb >= 0 ? models.freeDiskMb / 1024 : null;
  const lowDisk = freeGb !== null && freeGb < MIN_FREE_GB;

  const handleInstall = async () => {
    if (!missing) return;
    setInstalling(true);
    setError(null);
    // Seed progress so the bars appear immediately.
    setDownloads((prev) => {
      const next = { ...prev };
      for (const m of missing) {
        next[`${m.kind}/${m.id}`] = { downloaded: 0, total: m.approxBytes ?? 1 };
      }
      return next;
    });
    const res = await api.installMissingVoiceModels(missing, closeSignal());
    if (!res.ok) { setError(res.error); setInstalling(false); }
  };

  const dialog = (body: ReactNode) => (
    <Dialog title="Set up voice mode" size="wide" closeOnBackdrop={false} onClose={() => { if (installing) setMinimized(true); else onCancel(); }}>
      {body}
    </Dialog>
  );

  if (loading || !models || !missing) {
    return dialog(error
      ? <LoadFailed what="the voice models" error={error} onRetry={() => { setLoading(true); setLoadTry((n) => n + 1); }} />
      : <Loading />);
  }

  // Nothing to install: defer to caller (shouldn't normally render at all).
  if (missing.length === 0) {
    setTimeout(onComplete, 0);
    return null;
  }

  // Minimized pill: still anchored above the chat input, just compact.
  if (minimized) {
    const totalDone = missing.reduce((s, m) => {
      const dl = downloads[`${m.kind}/${m.id}`];
      return s + (dl?.downloaded ?? 0);
    }, 0);
    const pct = totalBytes > 0 ? Math.min(100, (totalDone / totalBytes) * 100) : 0;
    // A note over the message box, drawn on the stage like the windows are.
    return createPortal(
      <div className="fixed inset-x-2 bottom-36 z-30 flex justify-center">
        <div className="toast max-w-full">
          <Icon name="download" />
          <span>Voice models downloading… {pct.toFixed(0)}%</span>
          <Button kind="word" small onClick={() => setMinimized(false)}>Show</Button>
        </div>
      </div>,
      stageRoot(),
    );
  }

  return dialog((
    <div className="space-y-4">
      <p className="t-desc">A one-time download. Your audio stays on this Mac.</p>

      <div>
        {missing.map((m) => {
          const dl = downloads[`${m.kind}/${m.id}`];
          const pct = dl && dl.total > 0 ? Math.min(100, (dl.downloaded / dl.total) * 100) : 0;
          return (
            <div key={`${m.kind}/${m.id}`} className="row py-2 space-y-1">
              <div className="flex justify-between items-baseline gap-3 t-desc">
                <span className="text-ink min-w-0 break-words">{m.label}</span>
                <span className="shrink-0 tabular-nums">
                  {dl ? `${formatBytes(dl.downloaded)} / ${formatBytes(dl.total)}` : (m.approxBytes ? `~${formatBytes(m.approxBytes)}` : 'unknown')}
                </span>
              </div>
              {installing && <div className="bar"><i style={{ width: `${pct}%` }} /></div>}
            </div>
          );
        })}
        <div className="row flex justify-between py-2 t-desc">
          <span>Total</span>
          <span className="text-ink tabular-nums">~{formatBytes(totalBytes)}</span>
        </div>
        {freeGb !== null && (
          <div className="row flex justify-between py-2 t-desc">
            <span>Free disk</span>
            <span className={`${lowDisk ? 'text-error-ink' : ''} tabular-nums`}>{freeGb.toFixed(1)} GB</span>
          </div>
        )}
      </div>

      {lowDisk && <Note kind="error">Not enough disk space. Voice needs at least {MIN_FREE_GB}&nbsp;GB free.</Note>}

      {error && <Note kind="error">{error}</Note>}

      <div className="flex justify-end gap-2 pt-2">
        {!installing ? (
          <>
            <Button kind="word" onClick={onCancel}>
              Not now
            </Button>
            <Button kind="main" onClick={() => void handleInstall()} disabled={lowDisk}>
              Download &amp; enable
            </Button>
          </>
        ) : (
          <Button onClick={() => setMinimized(true)}>
            Run in background
          </Button>
        )}
      </div>
    </div>
  ));
};
