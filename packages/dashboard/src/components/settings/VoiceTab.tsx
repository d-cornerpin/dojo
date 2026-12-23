// ── Settings → The Voice tab. VAD options, STT labels and `formatBytes` come from voice-options.ts.

import { noteVoiceInstallFailure } from '../../lib/voice-install-failures';
import { useState, useEffect, useRef } from 'react';
import { useUnmountSignal } from '../../lib/use-unmount-signal';
import * as api from '../../lib/api';
import { useWebSocket } from '../../hooks/useWebSocket';
import { invalidateSavedVoiceSettings } from '../../hooks/useVoiceMode';
import { useToast } from '../../hooks/useToast';
import { voiceSaveRefusal } from './voice-save-error';
import { VAD_OPTIONS, STT_LABELS, formatBytes, movesSlider } from './voice-options';


export const VoiceTab = () => {
  const ws = useWebSocket();
  const [voices, setVoices] = useState<api.VoicePreset[]>([]);
  const [defaultVoice, setDefaultVoice] = useState('am_michael');
  const [models, setModels] = useState<api.VoiceModelsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadTry, setLoadTry] = useState(0);

  // Settings (loaded from config table)
  const [voice, setVoice] = useState('am_michael');
  const [speed, setSpeed] = useState(1.0);
  const [vad, setVad] = useState<'quick' | 'normal' | 'patient'>('quick');
  const [sttModel, setSttModel] = useState('moonshine-base');
  const [wakeWordEnabled, setWakeWordEnabled] = useState(false);
  const [wakePhrase, setWakePhrase] = useState('');
  const [sleepPhrase, setSleepPhrase] = useState('stop listening');
  const [bargeInEnabled, setBargeInEnabled] = useState(false);
  const [soundEffectsEnabled, setSoundEffectsEnabled] = useState(true);
  // The main agent's name gives the default wake phrase, as the server's default does.
  const [primaryAgentName, setPrimaryAgentName] = useState('Agent');
  const defaultWakePhrase = `hey ${primaryAgentName.toLowerCase()}`;

  const [savedKey, setSavedKey] = useState<string | null>(null);
  const toast = useToast();
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  // Active downloads keyed `${kind}/${id}`: an entry exists only while that download is in flight.
  const [downloads, setDownloads] = useState<Record<string, { downloaded: number; total: number }>>({});
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const closeSignal = useUnmountSignal();

  const refreshModels = async () => {
    const m = await api.getVoiceModels();
    if (m.ok) setModels(m.data);
  };

  const refreshVoices = async () => {
    const v = await api.getVoicePresets();
    if (v.ok) setVoices(v.data.voices);
  };

  // Custom voice import form.
  const [importName, setImportName] = useState('');
  const [importId, setImportId] = useState('');
  const [importLang, setImportLang] = useState<'en-us' | 'en-gb'>('en-us');
  const [importGender, setImportGender] = useState<'Male' | 'Female'>('Male');
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importMsg, setImportMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // ── Hume cloud TTS: the Local | Cloud sub-tabs; the choice persists as voice.tts_engine.
  // Cloud becomes the saved engine only once a valid Hume key is on file.
  const [ttsTab, setTtsTab] = useState<'local' | 'cloud'>('local');
  const [humeKeySet, setHumeKeySet] = useState(false);
  const [humeKeyInput, setHumeKeyInput] = useState('');
  const [humeKeyBusy, setHumeKeyBusy] = useState(false);
  const [humeKeyMsg, setHumeKeyMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [humeVoices, setHumeVoices] = useState<api.HumeVoiceInfo[]>([]);
  const [humeVoicesLoading, setHumeVoicesLoading] = useState(false);
  const [humeVoicesError, setHumeVoicesError] = useState<string | null>(null);
  const [cloudVoice, setCloudVoice] = useState('');
  const [cloudVoiceProvider, setCloudVoiceProvider] = useState<'HUME_AI' | 'CUSTOM_VOICE'>('HUME_AI');
  const [cloudDescription, setCloudDescription] = useState('');
  const [cloudSpeed, setCloudSpeed] = useState(1.0);

  const refreshHumeVoices = async () => {
    setHumeVoicesLoading(true);
    setHumeVoicesError(null);
    try {
      const r = await api.listHumeVoices();
      if (!r.ok) {
        setHumeVoicesError(r.error);
        setHumeVoices([]);
        return;
      }
      setHumeVoices(r.data.voices);
    } finally {
      setHumeVoicesLoading(false);
    }
  };

  const handleSetHumeKey = async () => {
    const k = humeKeyInput.trim();
    if (!k) {
      setHumeKeyMsg({ kind: 'err', text: 'Paste a Hume key first.' });
      return;
    }
    setHumeKeyBusy(true);
    setHumeKeyMsg(null);
    try {
      const r = await api.setHumeKey(k);
      if (!r.ok) {
        setHumeKeyMsg({ kind: 'err', text: r.error });
        return;
      }
      setHumeKeySet(true);
      setHumeKeyInput('');
      setHumeKeyMsg({ kind: 'ok', text: 'Loading voices…' });
      await refreshHumeVoices();
      setHumeKeyMsg(null);
    } finally {
      setHumeKeyBusy(false);
    }
  };

  const handleClearHumeKey = async () => {
    if (!confirm('Clear the Hume key? Cloud voices stop until you add one.')) return;
    const r = await api.clearHumeKey();
    if (!r.ok) {
      setHumeKeyMsg({ kind: 'err', text: r.error });
      return;
    }
    setHumeKeySet(false);
    setHumeVoices([]);
    setHumeKeyMsg({ kind: 'ok', text: 'Key cleared.' });
    // If we were on the Cloud tab, snap back to Local: the engine dropped out from under us.
    if (ttsTab === 'cloud') {
      setTtsTab('local');
      void saveSetting('voice.tts_engine', 'local', 'engine');
    }
  };

  const handleCloudPreview = async () => {
    if (!cloudVoice) {
      setPreviewError('Pick a Hume voice first.');
      return;
    }
    setPreviewError(null);
    setPreviewing(true);
    try {
      const blob = await api.fetchCloudVoicePreview({
        voice: cloudVoice,
        voiceProvider: cloudVoiceProvider,
        description: cloudDescription.trim() || undefined,
        speed: cloudSpeed,
      });
      if (previewAudioRef.current) {
        try { previewAudioRef.current.pause(); } catch { /* ignore */ }
      }
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      previewAudioRef.current = audio;
      audio.onended = () => URL.revokeObjectURL(url);
      await audio.play();
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setPreviewing(false);
    }
  };

  const handleSwitchTtsTab = async (next: 'local' | 'cloud') => {
    if (next === ttsTab) return;
    if (next === 'cloud' && !humeKeySet) {
      // Don't persist cloud as the engine when there's no key yet.
      // Show the Cloud tab anyway so the user can enter a key.
      setTtsTab('cloud');
      return;
    }
    setTtsTab(next);
    await saveSetting('voice.tts_engine', next, 'engine');
  };

  useEffect(() => {
    let mounted = true;
    const load = async () => {
      const [
        presets, modelsRes, vSetting, sSetting, vadSetting, sttSetting,
        wakeEnabled, wakeP, sleepP, primaryName, bargeIn, sfx,
        ttsEngineSetting, cloudVoiceSetting, cloudVoiceProviderSetting,
        cloudDescriptionSetting, cloudSpeedSetting, humeStatus,
      ] = await Promise.all([
        api.getVoicePresets(),
        api.getVoiceModels(),
        api.getSetting('voice.preferred_voice'),
        api.getSetting('voice.playback_speed'),
        api.getSetting('voice.vad_sensitivity'),
        api.getSetting('voice.stt_model'),
        api.getSetting('voice.wake_word_enabled'),
        api.getSetting('voice.wake_phrase'),
        api.getSetting('voice.sleep_phrase'),
        api.getSetting('primary_agent_name'),
        api.getSetting('voice.barge_in_enabled'),
        api.getSetting('voice.sound_effects_enabled'),
        api.getSetting('voice.tts_engine'),
        api.getSetting('voice.cloud_voice'),
        api.getSetting('voice.cloud_voice_provider'),
        api.getSetting('voice.cloud_voice_description'),
        api.getSetting('voice.cloud_speed'),
        api.getHumeStatus(),
      ]);
      if (!mounted) return;
      // A failed read of any saved voice setting is not "the default": the toggles and phrase boxes save
      // what they show, so the tab is not offered until every setting was read.
      const settingReads = [vSetting, sSetting, vadSetting, sttSetting, wakeEnabled, wakeP, sleepP, primaryName, bargeIn, sfx,
        ttsEngineSetting, cloudVoiceSetting, cloudVoiceProviderSetting, cloudDescriptionSetting, cloudSpeedSetting];
      if (settingReads.some((r) => !r.ok)) { setLoadFailed(true); setLoading(false); return; }
      setLoadFailed(false);
      if (presets.ok) {
        setVoices(presets.data.voices);
        setDefaultVoice(presets.data.defaultVoice);
        if (!vSetting.ok || !vSetting.data.value) setVoice(presets.data.defaultVoice);
      }
      if (modelsRes.ok) {
        setModels(modelsRes.data);
        // Prefer the server-reported defaultSttModel; fall back to defaultWhisper for
        // builds that don't expose the new key, so an in-place upgrade still works.
        if (!sttSetting.ok || !sttSetting.data.value) {
          const fallback = (modelsRes.data as { defaultSttModel?: string }).defaultSttModel
            ?? modelsRes.data.defaultWhisper;
          setSttModel(fallback);
        }
      }
      if (vSetting.ok && vSetting.data.value) setVoice(vSetting.data.value);
      if (sSetting.ok && sSetting.data.value) {
        const n = Number(sSetting.data.value);
        if (Number.isFinite(n)) setSpeed(n);
      }
      if (vadSetting.ok && vadSetting.data.value === 'quick') setVad('quick');
      if (vadSetting.ok && vadSetting.data.value === 'normal') setVad('normal');
      if (vadSetting.ok && vadSetting.data.value === 'patient') setVad('patient');
      if (sttSetting.ok && sttSetting.data.value) setSttModel(sttSetting.data.value);
      if (wakeEnabled.ok && wakeEnabled.data.value === 'true') setWakeWordEnabled(true);
      if (wakeP.ok && wakeP.data.value) setWakePhrase(wakeP.data.value);
      if (sleepP.ok && sleepP.data.value) setSleepPhrase(sleepP.data.value);
      if (primaryName.ok && primaryName.data.value && primaryName.data.value.trim()) {
        setPrimaryAgentName(primaryName.data.value.trim());
      }
      if (bargeIn.ok && bargeIn.data.value === 'true') setBargeInEnabled(true);
      // Sound effects default ON: only flip off when explicitly stored as 'false'.
      if (sfx.ok && sfx.data.value === 'false') setSoundEffectsEnabled(false);
      // Hume cloud TTS state
      if (humeStatus.ok) setHumeKeySet(humeStatus.data.keySet);
      if (ttsEngineSetting.ok && ttsEngineSetting.data.value === 'cloud' && humeStatus.ok && humeStatus.data.keySet) {
        setTtsTab('cloud');
      }
      if (cloudVoiceSetting.ok && cloudVoiceSetting.data.value) setCloudVoice(cloudVoiceSetting.data.value);
      if (cloudVoiceProviderSetting.ok && cloudVoiceProviderSetting.data.value === 'CUSTOM_VOICE') {
        setCloudVoiceProvider('CUSTOM_VOICE');
      }
      if (cloudDescriptionSetting.ok && cloudDescriptionSetting.data.value) {
        setCloudDescription(cloudDescriptionSetting.data.value);
      }
      if (cloudSpeedSetting.ok && cloudSpeedSetting.data.value) {
        const n = Number(cloudSpeedSetting.data.value);
        if (Number.isFinite(n) && n >= 0.5 && n <= 2) setCloudSpeed(n);
      }
      // Pull Hume voices if the key is set; non-blocking.
      if (humeStatus.ok && humeStatus.data.keySet) {
        void refreshHumeVoices();
      }
      setLoading(false);
    };
    void load();
    return () => { mounted = false; };
  }, [loadTry]);

  // Multiple downloads can be in flight at once, so progress is keyed by
  // `kind/id` and each row renders its own bar.
  useEffect(() => {
    const unsub = ws.subscribe('voice:model_download', (event) => {
      if (event.type !== 'voice:model_download') return;
      const { kind, modelId, bytesDownloaded, bytesTotal } = event.data;
      const key = `${kind}/${modelId}`;
      setDownloads((prev) => ({ ...prev, [key]: { downloaded: bytesDownloaded, total: bytesTotal } }));
      // Once complete, refresh the on-disk list and drop the bar after a short delay.
      if (bytesTotal > 0 && bytesDownloaded >= bytesTotal) {
        void refreshModels();
        setTimeout(() => {
          setDownloads((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }, 1500);
      }
    });
    return unsub;
  }, [ws]);

  // A failed download/install broadcasts voice:model_install_error; without this the
  // progress row would stall at its last fraction forever.
  useEffect(() => {
    const unsub = ws.subscribe('voice:model_install_error', (event) => {
      if (event.type !== 'voice:model_install_error') return;
      const { kind, modelId, error: reason } = event.data;
      noteVoiceInstallFailure(kind, modelId, reason);
      const key = `${kind}/${modelId}`;
      setInstallError(`${kind} download failed: ${reason}`);
      setInstalling((cur) => (cur === key ? null : cur));
      setDownloads((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    });
    return unsub;
  }, [ws]);

  const flashSaved = (key: string) => {
    setSavedKey(key);
    setTimeout(() => setSavedKey((cur) => (cur === key ? null : cur)), 1500);
  };

  const saveSetting = async (key: string, value: string, uiKey: string) => {
    const res = await api.setSetting(key, value);
    const stored = res.ok;
    if (!res.ok) toast.error(voiceSaveRefusal(uiKey, res.error));
    if (stored) flashSaved(uiKey);
    return stored;
  };

  const handlePreview = async (previewVoice: string) => {
    setPreviewError(null);
    setPreviewing(true);
    try {
      const blob = await api.fetchVoicePreview(previewVoice, speed);
      if (previewAudioRef.current) {
        try { previewAudioRef.current.pause(); } catch { /* ignore */ }
      }
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      previewAudioRef.current = audio;
      audio.onended = () => URL.revokeObjectURL(url);
      await audio.play();
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setPreviewing(false);
    }
  };

  const handleInstall = async (kind: 'whisper' | 'kokoro' | 'moonshine', id: string) => {
    setInstallError(null);
    setInstalling(`${kind}/${id}`);
    const res = await api.installVoiceModel(kind, id, closeSignal());
    if (!res.ok) setInstallError(res.error);
    await refreshModels();
    // A refused request sends no websocket event, so the placeholder bar would never be cleared.
    if (!res.ok) setDownloads((prev) => { const next = { ...prev }; delete next[`${kind}/${id}`]; return next; });
    setInstalling(null);
  };

  const handleDelete = async (kind: 'whisper' | 'kokoro' | 'moonshine', id: string) => {
    if (!confirm('Delete this model? You can download it again here.')) return;
    setInstallError(null);
    const res = await api.deleteVoiceModel(kind, id);
    if (!res.ok) setInstallError(res.error);
    await refreshModels();
  };

  // Candidate voice id from a display name. Kokoro convention: first char language (a=US, b=GB),
  // second char gender (f/m), then underscore + slug; '' when the name has nothing to slug.
  const buildVoiceId = (name: string, lang: 'en-us' | 'en-gb', gender: 'Male' | 'Female'): string => {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
    if (!slug) return '';
    const langChar = lang === 'en-gb' ? 'b' : 'a';
    const genderChar = gender === 'Female' ? 'f' : 'm';
    return `${langChar}${genderChar}_${slug}`;
  };

  const handleImportVoice = async () => {
    if (!importFile) {
      setImportMsg({ kind: 'err', text: 'Choose a .bin file first.' });
      return;
    }
    const name = importName.trim();
    if (!name) {
      setImportMsg({ kind: 'err', text: 'Give the voice a name.' });
      return;
    }
    const id = (importId.trim() || buildVoiceId(name, importLang, importGender)).toLowerCase();
    setImportBusy(true);
    setImportMsg(null);
    try {
      const res = await api.importCustomVoice({
        id,
        name,
        language: importLang,
        gender: importGender,
        file: importFile,
      });
      if (!res.ok) {
        setImportMsg({ kind: 'err', text: res.error });
        return;
      }
      setImportMsg({ kind: 'ok', text: `Imported ${res.data.name}. Try it with Preview.` });
      setImportFile(null);
      setImportName('');
      setImportId('');
      await refreshVoices();
      // Auto-select the new voice and save so the user can hit Preview straight away.
      setVoice(res.data.id);
      void saveSetting('voice.preferred_voice', res.data.id, 'voice');
    } catch (err) {
      setImportMsg({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setImportBusy(false);
    }
  };

  const handleDeleteCustomVoice = async (id: string, name: string) => {
    if (!confirm(`Delete "${name}"? You need the original .bin file to add it again.`)) return;
    const res = await api.deleteCustomVoice(id);
    if (!res.ok) {
      setImportMsg({ kind: 'err', text: res.error });
      return;
    }
    await refreshVoices();
    // If the user was using the deleted voice, fall back to the default.
    if (voice === id) {
      setVoice(defaultVoice);
      void saveSetting('voice.preferred_voice', defaultVoice, 'voice');
    }
    setImportMsg({ kind: 'ok', text: `Deleted ${name}.` });
  };

  if (loading) return <div className="loading-state">Loading voice settings...</div>;
  if (loadFailed) {
    return (
      <div className="tile">
        <div className="fhelp">Could not load your voice settings, so they can&apos;t be changed right now. Nothing has been changed.</div>
        <div className="srow" style={{ marginTop: 10 }}>
          <button type="button" className="btn btn--sm" onClick={() => { setLoading(true); setLoadTry((n) => n + 1); }}>Retry</button>
        </div>
      </div>
    );
  }

  const savedMark = (key: string) => savedKey === key && <span className="fhelp">Saved</span>;

  const toggleSwitch = (key: string, settingKey: string, on: boolean, set: (v: boolean) => void, label: string) => (
    <label className="flex items-center gap-3 cursor-pointer">
      <input
        type="checkbox"
        className="accent-cp-teal"
        checked={on}
        onChange={(e) => {
          const next = e.target.checked;
          set(next);
          void saveSetting(settingKey, String(next), key).then((stored) => { if (!stored) set(!next); });
          invalidateSavedVoiceSettings();
        }}
      />
      <span className="text-sm text-ui">{label}</span>
    </label>
  );

  const speedCard = (key: string, settingKey: string, value: number, set: (v: number) => void) => (
    <div className="tile space-y-3">
      <h3 className="scard__title">Playback speed</h3>
      <p className="scard__desc">1.0x is normal speed.</p>
      <div className="flex items-center gap-3">
        <input
          type="range"
          aria-label="Playback speed"
          min={0.8} max={1.4} step={0.05}
          value={value}
          onChange={(e) => set(Number(e.target.value))}
          onPointerUp={() => void saveSetting(settingKey, String(value), key)}
          onKeyUp={(e) => { if (movesSlider(e.key)) void saveSetting(settingKey, String(value), key); }}
          className="flex-1 min-w-0 accent-cp-teal"
        />
        <span className="text-sm font-mono text-ui w-12 text-right">{value.toFixed(2)}x</span>
        {savedMark(key)}
      </div>
    </div>
  );

  const textField = (label: string, key: string, value: string, set: (v: string) => void, fallback: string) => (
    <label className="block">
      <span className="flabel">{label}</span>
      <input
        type="text"
        value={value}
        onChange={(e) => set(e.target.value)}
        onBlur={() => {
          const trimmed = value.trim() || fallback;
          if (trimmed !== value) set(trimmed);
          void saveSetting(key, trimmed, 'wake');
          invalidateSavedVoiceSettings();
        }}
        placeholder={fallback}
        className="finput"
      />
    </label>
  );

  const progress = (dl: { downloaded: number; total: number }, bytes: boolean) => {
    const pct = dl.total > 0 ? Math.min(100, (dl.downloaded / dl.total) * 100) : 0;
    return (
      <div className="space-y-1">
        <div className="flex justify-between gap-2 fhelp">
          <span>{bytes ? `${formatBytes(dl.downloaded)} / ${formatBytes(dl.total)}` : ''}</span>
          <span>{pct.toFixed(0)}%</span>
        </div>
        <div className="h-1.5 bg-ui/[0.08] rounded-full overflow-hidden">
          <div className="h-full bg-cp-teal transition-all" style={{ width: `${pct}%` }} />
        </div>
      </div>
    );
  };

  const sttRow = (
    kind: 'moonshine' | 'whisper',
    m: { id: string; installed: boolean; bytes: number; approxBytes?: number | null },
    disabled: boolean,
  ) => {
    const key = `${kind}/${m.id}`;
    const dl = downloads[key];
    const isActive = m.id === sttModel;
    const download = () => {
      setDownloads((prev) => ({ ...prev, [key]: { downloaded: 0, total: m.approxBytes ?? 0 } }));
      void handleInstall(kind, m.id);
    };
    const setAsDefault = () => {
      if (disabled) return;
      setSttModel(m.id);
      void saveSetting('voice.stt_model', m.id, 'stt');
      if (!m.installed && !dl) download();
    };
    return (
      <div
        key={m.id}
        className={`glass-nested px-3 py-2.5 rounded-lg space-y-2 ${isActive ? 'ring-1 ring-cp-teal/40' : ''} ${disabled ? 'opacity-50 pointer-events-none' : ''}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-start gap-3 cursor-pointer flex-1 min-w-0">
            <input type="radio" name="stt-model" checked={isActive} onChange={setAsDefault} disabled={disabled} className="mt-1 shrink-0 accent-cp-teal" />
            <div className="min-w-0 break-words">
              <div className="text-sm text-ui">
                {STT_LABELS[m.id] ?? m.id}
                {isActive && <span className="badge badge--sensei ml-2">Default</span>}
              </div>
              <div className="fhelp">
                {m.installed
                  ? `${formatBytes(m.bytes)} on disk`
                  : m.approxBytes ? `~${formatBytes(m.approxBytes)} to download` : kind === 'moonshine' ? '~65 MB to download' : 'Not installed'}
              </div>
            </div>
          </label>
          {!m.installed && !dl && (
            <button type="button" onClick={download} disabled={disabled || installing === key} className="btn btn--sm">Download</button>
          )}
          {m.installed && !isActive && (
            <button type="button" onClick={() => void handleDelete(kind, m.id)} disabled={disabled} className="btn btn--sm btn--danger">Delete</button>
          )}
        </div>
        {dl && progress(dl, true)}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Cloud is selectable without a key (picking it shows the key form); it is only saved once a key is on file. */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="tabs" role="group" aria-label="Text-to-speech">
          {(['local', 'cloud'] as const).map((opt) => (
            <button
              key={opt}
              type="button"
              aria-pressed={ttsTab === opt}
              onClick={() => void handleSwitchTtsTab(opt)}
              className={`tab ${ttsTab === opt ? 'is-active' : ''}`}
            >
              {opt === 'local' ? 'Local (Kokoro)' : 'Cloud (Hume)'}
            </button>
          ))}
        </div>
        {savedMark('engine')}
        {ttsTab === 'cloud' && !humeKeySet && <span className="fhelp">Needs a key</span>}
      </div>

      <div className="scards">
      {ttsTab === 'local' && (<>
      <div className="tile space-y-3">
        <h3 className="scard__title">Voice</h3>
        <p className="scard__desc">Your agents read replies aloud in this voice.</p>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Voice"
            value={voice}
            onChange={(e) => { setVoice(e.target.value); void saveSetting('voice.preferred_voice', e.target.value, 'voice'); }}
            className="finput field--select flex-1 min-w-0"
          >
            {voices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} · {v.gender === 'Female' ? 'F' : 'M'} · {v.language}{v.id === defaultVoice ? ' (default)' : ''}{v.custom ? ' · custom' : ''}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => void handlePreview(voice)} disabled={previewing} className="btn btn--primary">
            {previewing ? 'Loading...' : 'Preview'}
          </button>
          {savedMark('voice')}
        </div>
        {previewError && <p className="note--bad">{previewError}</p>}
      </div>

      {speedCard('speed', 'voice.playback_speed', speed, setSpeed)}

      <div className="tile space-y-3">
        <h3 className="scard__title">Custom voices</h3>
        <p className="scard__desc">Add your own Kokoro voice from a .bin file.</p>
        {voices.filter((v) => v.custom).map((v) => (
          <div key={v.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="flex-1 min-w-0 break-words text-ui">{v.name} <span className="fhelp">· {v.id}</span></span>
            <button type="button" onClick={() => void handlePreview(v.id)} disabled={previewing} className="btn btn--sm">Preview</button>
            <button type="button" onClick={() => void handleDeleteCustomVoice(v.id, v.name)} className="btn btn--sm btn--danger">Delete</button>
          </div>
        ))}
        <label className="block">
          <span className="flabel">Display name</span>
          <input type="text" value={importName} onChange={(e) => setImportName(e.target.value)} placeholder="My voice" className="finput" />
        </label>
        <label className="block">
          <span className="flabel">Voice id (optional)</span>
          <input
            type="text"
            value={importId}
            onChange={(e) => setImportId(e.target.value)}
            placeholder={importName ? buildVoiceId(importName, importLang, importGender) : 'am_myvoice'}
            className="finput"
          />
        </label>
        <label className="block">
          <span className="flabel">Language</span>
          <select value={importLang} onChange={(e) => setImportLang(e.target.value as 'en-us' | 'en-gb')} className="finput field--select">
            <option value="en-us">English (US)</option>
            <option value="en-gb">English (UK)</option>
          </select>
        </label>
        <label className="block">
          <span className="flabel">Gender</span>
          <select value={importGender} onChange={(e) => setImportGender(e.target.value as 'Male' | 'Female')} className="finput field--select">
            <option value="Male">Male</option>
            <option value="Female">Female</option>
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-2">
          {/* The native file input stays hidden behind a button so it matches the theme. */}
          <label className="btn btn--sm cursor-pointer">
            Choose file
            <input type="file" accept=".bin,application/octet-stream" onChange={(e) => setImportFile(e.target.files?.[0] ?? null)} className="hidden" />
          </label>
          <span className="fhelp min-w-0 break-words">{importFile ? importFile.name : 'No file chosen'}</span>
        </div>
        <button type="button" onClick={() => void handleImportVoice()} disabled={importBusy || !importFile || !importName.trim()} className="btn btn--primary">
          {importBusy ? 'Importing...' : 'Import voice'}
        </button>
        {importMsg && <p className={importMsg.kind === 'ok' ? 'note--ok' : 'note--bad'}>{importMsg.text}</p>}
      </div>
      </>)}

      {ttsTab === 'cloud' && (<>
      <div className="tile space-y-3">
        <h3 className="scard__title">Hume API key</h3>
        <p className="scard__desc">Cloud voices need a Hume key. It stays on this Mac.</p>
        <p className="fhelp">
          <a href="https://platform.hume.ai/settings/keys" target="_blank" rel="noopener noreferrer" className="link">Get a key ↗</a>
          {' · '}
          <a href="https://platform.hume.ai/sign-up" target="_blank" rel="noopener noreferrer" className="link">Sign up ↗</a>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {humeKeySet ? (
            <>
              <span className="fhelp">Key set.</span>
              <button type="button" onClick={() => void handleClearHumeKey()} className="btn btn--sm btn--danger">Clear key</button>
            </>
          ) : (
            <>
              <input
                type="password"
                aria-label="Hume API key"
                value={humeKeyInput}
                onChange={(e) => setHumeKeyInput(e.target.value)}
                placeholder="Paste Hume API key"
                className="finput flex-1 min-w-0"
              />
              <button type="button" onClick={() => void handleSetHumeKey()} disabled={humeKeyBusy || !humeKeyInput.trim()} className="btn btn--primary">
                {humeKeyBusy ? 'Checking...' : 'Save key'}
              </button>
            </>
          )}
        </div>
        {humeKeyMsg && <p className={humeKeyMsg.kind === 'ok' ? 'note--ok' : 'note--bad'}>{humeKeyMsg.text}</p>}
      </div>

      <div className="tile space-y-3">
        <h3 className="scard__title">Voice</h3>
        <p className="scard__desc">Hume voices, plus ones saved in your Hume account.</p>
        {!humeKeySet ? (
          <p className="fhelp">Add a Hume key to see the voices.</p>
        ) : humeVoicesLoading ? (
          <p className="fhelp">Loading...</p>
        ) : humeVoicesError ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="note--bad flex-1 min-w-0 break-words">{humeVoicesError}</span>
            <button type="button" onClick={() => void refreshHumeVoices()} className="btn btn--sm">Retry</button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Cloud voice"
              value={cloudVoice}
              onChange={(e) => {
                const selected = humeVoices.find((v) => v.id === e.target.value);
                setCloudVoice(e.target.value);
                if (selected) {
                  setCloudVoiceProvider(selected.provider);
                  void saveSetting('voice.cloud_voice_provider', selected.provider, 'cloud_voice');
                }
                void saveSetting('voice.cloud_voice', e.target.value, 'cloud_voice');
              }}
              className="finput field--select flex-1 min-w-0"
            >
              <option value="">Pick a voice</option>
              {humeVoices.map((v) => (
                <option key={`${v.provider}:${v.id}`} value={v.id}>
                  {v.name} {v.provider === 'CUSTOM_VOICE' ? '· custom' : ''}
                </option>
              ))}
            </select>
            <button type="button" onClick={() => void handleCloudPreview()} disabled={previewing || !cloudVoice} className="btn btn--primary">
              {previewing ? 'Loading...' : 'Preview'}
            </button>
            {savedMark('cloud_voice')}
          </div>
        )}
        {previewError && <p className="note--bad">{previewError}</p>}
      </div>

      <div className="tile space-y-3">
        <h3 className="scard__title">Speaking style</h3>
        <p className="scard__desc">How the cloud voice should sound. An agent can change it for one reply.</p>
        <textarea
          aria-label="Speaking style"
          value={cloudDescription}
          onChange={(e) => setCloudDescription(e.target.value.slice(0, 500))}
          onBlur={() => void saveSetting('voice.cloud_voice_description', cloudDescription, 'cloud_desc')}
          placeholder="Speak warmly and conversationally."
          rows={2}
          className="finput"
          style={{ height: 'auto' }}
        />
        <div className="flex items-center justify-between fhelp">
          <span>{cloudDescription.length} / 500</span>
          {savedMark('cloud_desc')}
        </div>
      </div>

      {speedCard('cloud_speed', 'voice.cloud_speed', cloudSpeed, setCloudSpeed)}
      </>)}

      <div className="tile space-y-3">
        <h3 className="scard__title">Turn-taking patience</h3>
        <p className="scard__desc">How long your agent waits when you pause.</p>
        <div className="flex flex-col gap-2">
          {VAD_OPTIONS.map((opt) => (
            <label key={opt.id} className="flex items-start gap-3 cursor-pointer">
              <input
                type="radio"
                name="vad"
                value={opt.id}
                checked={vad === opt.id}
                onChange={() => { setVad(opt.id); void saveSetting('voice.vad_sensitivity', opt.id, 'vad'); }}
                className="mt-1 shrink-0 accent-cp-teal"
              />
              <div className="min-w-0">
                <div className="text-sm text-ui">{opt.label}</div>
                <div className="fhelp">{opt.hint}</div>
              </div>
            </label>
          ))}
          {savedMark('vad')}
        </div>
      </div>

      <div className="tile space-y-3">
        <h3 className="scard__title">Voice interruption {savedMark('barge')}</h3>
        <p className="scard__desc">Talking over your agent stops its reply, on the dashboard and on calls.</p>
        {toggleSwitch('barge', 'voice.barge_in_enabled', bargeInEnabled, setBargeInEnabled, 'Allow voice to interrupt the agent')}
        <p className="fhelp">
          On speakers the mic may hear the agent and interrupt it, so headphones work best. When off, a call answers
          you after the reply; on the dashboard, wait until it finishes.
        </p>
      </div>

      <div className="tile space-y-3">
        <h3 className="scard__title">Sound effects {savedMark('sfx')}</h3>
        <p className="scard__desc">Chimes when voice mode wakes, sleeps and sends your message.</p>
        {toggleSwitch('sfx', 'voice.sound_effects_enabled', soundEffectsEnabled, setSoundEffectsEnabled, 'Play voice mode sound effects')}
      </div>

      <div className="tile space-y-3">
        <h3 className="scard__title">Hands-free wake word {savedMark('wake')}</h3>
        <p className="scard__desc">Voice mode waits for your phrase before sending speech to the open chat.</p>
        {toggleSwitch('wake', 'voice.wake_word_enabled', wakeWordEnabled, setWakeWordEnabled, 'Enable wake word')}
        <div className={`space-y-3 ${wakeWordEnabled ? '' : 'opacity-50 pointer-events-none'}`}>
          {textField('Wake phrase', 'voice.wake_phrase', wakePhrase, setWakePhrase, defaultWakePhrase)}
          {textField('Sleep phrase (puts it back to sleep)', 'voice.sleep_phrase', sleepPhrase, setSleepPhrase, 'stop listening')}
        </div>
        <p className="fhelp">Always listening uses more of your Mac's processor.</p>
      </div>

      <div className="tile space-y-3">
        <h3 className="scard__title">Speech-to-text model</h3>
        <p className="scard__desc">Turns your speech into text. The Default one is in use.</p>
        {models?.moonshine && sttRow('moonshine', { ...models.moonshine, id: 'moonshine-base' }, false)}
        {models && models.whisperBinaryAvailable === false && (
          <p className="note--warn">
            Whisper models are greyed out until you run <code className="font-mono break-all">brew install whisper-cpp</code> in Terminal.
          </p>
        )}
        {models?.whisper.map((m) => sttRow('whisper', m, models.whisperBinaryAvailable === false))}
        {savedMark('stt')}
        <p className="fhelp">
          To delete the Default model, pick another first.
          {models && models.freeDiskMb >= 0 ? ` ${(models.freeDiskMb / 1024).toFixed(1)} GB free.` : ''}
        </p>
      </div>

      {models?.kokoro && (
        <div className="tile space-y-3">
          <h3 className="scard__title">Text-to-speech model</h3>
          <p className="scard__desc">Kokoro speaks your agents' replies. About 330 MB.</p>
          <div className="glass-nested px-3 py-2.5 rounded-lg space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm text-ui">Kokoro 82M</div>
                <div className="fhelp">
                  {models.kokoro.installed
                    ? `${formatBytes(models.kokoro.bytes)} on disk${models.kokoroLoaded ? ' · in memory' : ''}`
                    : 'Downloads at your first voice session'}
                </div>
              </div>
              {!models.kokoro.installed && (
                <button
                  type="button"
                  onClick={() => {
                    const id = models.kokoro!.id;
                    setDownloads((prev) => ({ ...prev, [`kokoro/${id}`]: { downloaded: 0, total: 100 } }));
                    void handleInstall('kokoro', id);
                  }}
                  disabled={installing === `kokoro/${models.kokoro.id}`}
                  className="btn btn--sm"
                >
                  {installing === `kokoro/${models.kokoro.id}` ? 'Downloading...' : 'Download'}
                </button>
              )}
            </div>
            {models.kokoro.installed && (
              <p className="fhelp">The backup voice: it speaks when a cloud voice fails, so it stays installed.</p>
            )}
            {downloads[`kokoro/${models.kokoro.id}`] && progress(downloads[`kokoro/${models.kokoro.id}`], false)}
          </div>
          {models.totalDiskBytes > 0 && <p className="fhelp">All voice models: {formatBytes(models.totalDiskBytes)}</p>}
        </div>
      )}
      </div>
      {installError && <p className="note--bad">{installError}</p>}
    </div>
  );
};
