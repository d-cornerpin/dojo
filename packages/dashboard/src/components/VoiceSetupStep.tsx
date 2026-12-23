/**
 * OOBE step that walks new users through voice-mode setup:
 *   1. Microphone permission
 *   2. Download voice models (in the background)
 *   3. Pick a voice (preview each)
 *
 * Entirely skippable. Settings → Voice can do all of this later.
 */
import { noteVoiceInstallFailure } from '../lib/voice-install-failures';
import { useEffect, useState } from 'react';
import { useUnmountSignal } from '../lib/use-unmount-signal';
import * as api from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { formatBytes } from './settings/voice-options';
import { DownloadBar, useClip, VoicePicker } from './VoicePicker';
import { Button, Note, Row } from './ui';

type Status = 'idle' | 'granted' | 'denied' | 'unsupported';

export const VoiceSetupStep = () => {
  const ws = useWebSocket();
  const [micStatus, setMicStatus] = useState<Status>('idle');
  const [voices, setVoices] = useState<api.VoicePreset[]>([]);
  const [voice, setVoice] = useState('');
  const [defaultVoice, setDefaultVoice] = useState('');
  const [models, setModels] = useState<api.VoiceModelsResponse | null>(null);
  const [downloads, setDownloads] = useState<Record<string, { downloaded: number; total: number }>>({});
  const [downloadStarted, setDownloadStarted] = useState(false);
  const clip = useClip();
  const [error, setError] = useState<string | null>(null);
  const closeSignal = useUnmountSignal();

  // Initial load: voices + model state + any saved preferred voice
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      api.getVoicePresets(),
      api.getVoiceModels(),
      api.getSetting('voice.preferred_voice'),
    ]).then(([presetsRes, modelsRes, vSetting]) => {
      if (cancelled) return;
      if (presetsRes.ok) {
        setVoices(presetsRes.data.voices);
        setDefaultVoice(presetsRes.data.defaultVoice);
        if (vSetting.ok && vSetting.data.value) setVoice(vSetting.data.value);
      } else {
        setError('Could not load the voice list.');
      }
      if (modelsRes.ok) setModels(modelsRes.data);
    });
    return () => { cancelled = true; };
  }, []);

  // Subscribe to download progress
  useEffect(() => {
    const unsub = ws.subscribe('voice:model_download', (event) => {
      if (event.type !== 'voice:model_download') return;
      const { kind, modelId, bytesDownloaded, bytesTotal } = event.data;
      setDownloads((prev) => ({ ...prev, [`${kind}/${modelId}`]: { downloaded: bytesDownloaded, total: bytesTotal } }));
      // Refresh model state at the end so installed flag flips
      if (bytesTotal > 0 && bytesDownloaded >= bytesTotal) {
        void api.getVoiceModels().then((r) => { if (r.ok) setModels(r.data); });
      }
    });
    return unsub;
  }, [ws]);

  // Surface a failed download/install: without this the bar stays stuck at
  // whatever fraction it stalled on. Clear that model's progress, show the error.
  useEffect(() => {
    const unsub = ws.subscribe('voice:model_install_error', (event) => {
      if (event.type !== 'voice:model_install_error') return;
      const { kind, modelId, error: reason } = event.data;
      noteVoiceInstallFailure(kind, modelId, reason);
      setError(`${kind} download failed: ${reason}`);
      setDownloadStarted(false);
      setDownloads((prev) => {
        const next = { ...prev };
        delete next[`${kind}/${modelId}`];
        return next;
      });
    });
    return unsub;
  }, [ws]);

  const requestMic = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicStatus('unsupported');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      setMicStatus('granted');
    } catch {
      setMicStatus('denied');
    }
  };

  const startDownload = async () => {
    if (!models) return;
    setDownloadStarted(true);
    setError(null);
    try {
      const res = await api.installMissingVoiceModels(models.missing, closeSignal());
      if (!res.ok) {
        setError(res.error);
        setDownloadStarted(false); // let the person try again
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setDownloadStarted(false);
    }
  };

  const saveVoice = async (id: string) => {
    const prev = voice;
    setVoice(id);
    try {
      const result = await api.setSetting('voice.preferred_voice', id);
      if (!result.ok) {
        setVoice(prev);
        setError(`Could not save the voice: ${result.error}`);
      }
    } catch (err) {
      setVoice(prev);
      setError(`Could not save the voice: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const localDone = models?.phonon?.installed === true;
  const allModelsDone = models?.missing.length === 0;

  return (
    <div>
      <h3 className="t-title mb-1.5">Talk to your agents (optional)</h3>
      <p className="t-desc mb-3">It all runs on this Mac and no audio leaves it. You can change this later in Settings, Voice.</p>

      <Row
        name="Microphone"
        help={micStatus === 'idle' ? 'Your browser asks once.' : undefined}
        control={micStatus === 'granted'
          ? <span className="t-desc">Allowed</span>
          : micStatus === 'idle' && <Button small onClick={() => void requestMic()}>Allow microphone</Button>}
      >
        {micStatus === 'denied' ? <Note kind="error">Microphone blocked. Allow it in your browser's site settings, then reload.</Note>
          : micStatus === 'unsupported' ? <Note kind="error">This browser cannot use the microphone, so voice will not work here.</Note>
          : null}
      </Row>

      <Row name="Voice models" help={allModelsDone ? undefined : 'A one-time download.'} control={allModelsDone && <span className="t-desc">Installed</span>}>
        {!allModelsDone || error ? (<>
        {models?.missing.map((item) => {
          const dl = downloads[`${item.kind}/${item.id}`];
          return (
            <div key={`${item.kind}/${item.id}`} className="t-desc space-y-1">
              <div className="flex justify-between gap-2">
                <span className="text-ink min-w-0 break-words">{item.label}</span>
                <span className="shrink-0">{dl ? `${formatBytes(dl.downloaded)} / ${formatBytes(dl.total)}` : `about ${formatBytes(item.approxBytes)}`}</span>
              </div>
              {dl && <DownloadBar {...dl} />}
            </div>
          );
        })}
        {!allModelsDone && !downloadStarted && <Button small onClick={() => void startDownload()}>Download voice models</Button>}
        {error && <Note kind="error">{error}</Note>}
        </>) : null}
      </Row>

      <Row name="Voice">
        <VoicePicker voices={voices} value={voice} fallback={defaultVoice} clip={clip} ready={localDone} onChange={(id) => void saveVoice(id)} />
        {clip.error && <Note kind="error">{clip.error}</Note>}
      </Row>

      <p className="t-desc">Once voice is on, a mic button appears in the chat box.</p>
    </div>
  );
};
