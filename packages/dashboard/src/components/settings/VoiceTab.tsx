// ── Settings → The Voice tab. VAD options, STT labels and `formatBytes` come from voice-options.ts.

import { noteVoiceInstallFailure } from '../../lib/voice-install-failures';
import { useState, useEffect } from 'react';
import { useUnmountSignal } from '../../lib/use-unmount-signal';
import * as api from '../../lib/api';
import { useWebSocket } from '../../hooks/useWebSocket';
import { invalidateSavedVoiceSettings } from '../../hooks/useVoiceMode';
import { useToast } from '../../hooks/useToast';
import { voiceSaveRefusal } from './voice-save-error';
import { VAD_OPTIONS, STT_LABELS, formatBytes, movesSlider } from './voice-options';
import { DownloadBar, useClip, VoicePicker } from '../VoicePicker';
import { Button, Choice, Field, Icon, LoadFailed, Loading, Note, Question, Row, Select, SwitchRow } from '../ui';

export const VoiceTab = () => {
  const ws = useWebSocket();
  const [voices, setVoices] = useState<api.VoicePreset[]>([]);
  const [defaultVoice, setDefaultVoice] = useState('');
  const [models, setModels] = useState<api.VoiceModelsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadTry, setLoadTry] = useState(0);

  // Settings (loaded from config table)
  const [voice, setVoice] = useState('');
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
  const clip = useClip();
  // The delete or clear that is being asked about: a model's `kind/id`, or 'hume'.
  const [asking, setAsking] = useState<string | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  // Active downloads keyed `${kind}/${id}`: an entry exists only while that download is in flight.
  const [downloads, setDownloads] = useState<Record<string, { downloaded: number; total: number }>>({});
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
    setAsking(null);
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

  const handlePreview = (id: string) => clip.play(() => api.fetchVoicePreview(id, speed));

  const handleInstall = async (kind: api.VoiceKind, id: string) => {
    setInstallError(null);
    setInstalling(`${kind}/${id}`);
    const res = await api.installVoiceModel(kind, id, closeSignal());
    if (!res.ok) setInstallError(res.error);
    await refreshModels();
    // A refused request sends no websocket event, so the placeholder bar would never be cleared.
    if (!res.ok) setDownloads((prev) => { const next = { ...prev }; delete next[`${kind}/${id}`]; return next; });
    setInstalling(null);
  };

  const handleDelete = async (kind: api.VoiceKind, id: string) => {
    setAsking(null);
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

  if (loading) return <Loading />;
  if (loadFailed) {
    return <LoadFailed what="your voice settings, so nothing can be changed right now" onRetry={() => { setLoading(true); setLoadTry((n) => n + 1); }} />;
  }

  const savedMark = (...keys: string[]) => savedKey && keys.includes(savedKey) && <span className="t-desc">Saved</span>;

  const toggle = (key: string, settingKey: string, set: (v: boolean) => void) => (next: boolean) => {
    set(next);
    void saveSetting(settingKey, String(next), key).then((stored) => { if (!stored) set(!next); });
    invalidateSavedVoiceSettings();
  };

  // The local voice has a narrower range than the cloud one; a saved speed below it shows as its slowest.
  const speedField = (key: string, settingKey: string, saved: number, set: (v: number) => void, min: number) => {
    const value = Math.max(min, saved);
    return (
      <Field label="Speed">
        <div className="flex items-center gap-3">
          <input
            type="range"
            aria-label="Playback speed"
            min={min} max={1.4} step={0.05}
            value={value}
            onChange={(e) => set(Number(e.target.value))}
            onPointerUp={() => void saveSetting(settingKey, String(value), key)}
            onKeyUp={(e) => { if (movesSlider(e.key)) void saveSetting(settingKey, String(value), key); }}
            className="flex-1 min-w-0"
          />
          <span className="t-value w-12 text-right">{value.toFixed(2)}x</span>
          {savedMark(key)}
        </div>
      </Field>
    );
  };

  const textField = (label: string, key: string, value: string, set: (v: string) => void, fallback: string) => (
    <Field label={label}>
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
      />
    </Field>
  );

  const progress = (dl: { downloaded: number; total: number }) => (
    <>
      <div className="flex justify-between gap-2 t-desc">
        <span>{dl.total > 0 ? `${formatBytes(dl.downloaded)} / ${formatBytes(dl.total)}` : ''}</span>
        <span>{dl.total > 0 ? Math.min(100, (dl.downloaded / dl.total) * 100).toFixed(0) : 0}%</span>
      </div>
      <DownloadBar {...dl} />
    </>
  );

  const startDownload = (kind: api.VoiceKind, id: string, total: number) => {
    setDownloads((prev) => ({ ...prev, [`${kind}/${id}`]: { downloaded: 0, total } }));
    void handleInstall(kind, id);
  };

  const sttRow = (
    kind: 'moonshine' | 'whisper',
    m: { id: string; installed: boolean; bytes: number; approxBytes?: number | null },
    disabled: boolean,
  ) => {
    const key = `${kind}/${m.id}`;
    const dl = downloads[key];
    const isActive = m.id === sttModel;
    const [name, ...about] = (STT_LABELS[m.id] ?? m.id).split(' · ');
    const size = m.installed
      ? `${formatBytes(m.bytes)} on disk`
      : m.approxBytes ? `~${formatBytes(m.approxBytes)} to download` : kind === 'moonshine' ? '~65 MB to download' : 'Not installed';
    const download = () => startDownload(kind, m.id, m.approxBytes ?? 0);
    const use = () => {
      setSttModel(m.id);
      void saveSetting('voice.stt_model', m.id, 'stt');
      if (!m.installed && !dl) download();
    };
    return (
      <Row
        key={key}
        name={name}
        help={[...about, size].join(' · ')}
        control={(
          <div className="flex items-center gap-1">
            {!m.installed && !dl && <Button small onClick={download} disabled={disabled || installing === key}>Download</Button>}
            {isActive
              ? <span className="badge badge--on">Default</span>
              : <Button kind="word" small aria-label={`Use ${name}`} onClick={use} disabled={disabled}>Use</Button>}
            {m.installed && !isActive && <Button kind="danger" small onClick={() => setAsking(key)} disabled={disabled}>Delete</Button>}
          </div>
        )}
      >
        {dl || asking === key ? (<>
          {dl && progress(dl)}
          {asking === key && (
            <Question ask="Delete this model? You can download it again here." yes="Delete" onYes={() => void handleDelete(kind, m.id)} onCancel={() => setAsking(null)} />
          )}
        </>) : null}
      </Row>
    );
  };

  const local = models?.phonon;
  const localKey = `phonon/${local?.id}`;
  const patience = VAD_OPTIONS.find((o) => o.id === vad);

  return (
    <div className="space-y-4">
      {/* Cloud is selectable without a key (picking it shows the key form); it is only saved once a key is on file. */}
      <div className="flex flex-wrap items-center gap-2">
        <Choice label="Text-to-speech" value={ttsTab} options={[{ v: 'local', l: 'Local (Phonon)' }, { v: 'cloud', l: 'Cloud (Hume)' }]} onChange={(v) => void handleSwitchTtsTab(v)} />
        {savedMark('engine')}
        {ttsTab === 'cloud' && !humeKeySet && <span className="t-desc">Needs a key</span>}
      </div>

      <div className="scards">
      {ttsTab === 'local' && (<>
      <div className="card space-y-3">
        <h3 className="t-title">Voice {savedMark('voice')}</h3>
        <VoicePicker voices={voices} value={voice} fallback={defaultVoice} speed={speed} clip={clip}
          onChange={(id) => { setVoice(id); void saveSetting('voice.preferred_voice', id, 'voice'); }} />
        {clip.error && <Note kind="error">{clip.error}</Note>}
        {speedField('speed', 'voice.playback_speed', speed, setSpeed, 0.85)}
      </div>

      <div className="card space-y-3">
        <h3 className="t-title mb-1.5">Custom voices</h3>
        <p className="t-desc mb-3.5">Add your own Kokoro voice from a .bin file.</p>
        {voices.filter((v) => v.custom).map((v) => (
          <div key={v.id} className="flex flex-wrap items-center gap-2 t-body">
            <span className="flex-1 min-w-0 break-words text-ink">{v.name} <span className="t-desc">· {v.id}</span></span>
            <Button small onClick={() => void handlePreview(v.id)} disabled={clip.busy}>Preview</Button>
            <Button kind="danger" small onClick={() => void handleDeleteCustomVoice(v.id, v.name)}>Delete</Button>
          </div>
        ))}
        <Field label="Display name">
          <input type="text" value={importName} onChange={(e) => setImportName(e.target.value)} placeholder="My voice" />
        </Field>
        <Field label="Voice id (optional)">
          <input
            type="text"
            value={importId}
            onChange={(e) => setImportId(e.target.value)}
            placeholder={importName ? buildVoiceId(importName, importLang, importGender) : 'am_myvoice'}
          />
        </Field>
        <Field label="Language">
          <Select value={importLang} onChange={(e) => setImportLang(e.target.value as 'en-us' | 'en-gb')}>
            <option value="en-us">English (US)</option>
            <option value="en-gb">English (UK)</option>
          </Select>
        </Field>
        <Field label="Gender">
          <Select value={importGender} onChange={(e) => setImportGender(e.target.value as 'Male' | 'Female')}>
            <option value="Male">Male</option>
            <option value="Female">Female</option>
          </Select>
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          {/* The native file input stays hidden behind a button so it matches the theme. */}
          <label className="btn btn--quiet btn--s">
            Choose file
            <input type="file" accept=".bin,application/octet-stream" onChange={(e) => setImportFile(e.target.files?.[0] ?? null)} className="hidden" />
          </label>
          <span className="t-desc min-w-0 break-words">{importFile ? importFile.name : 'No file chosen'}</span>
        </div>
        <Button kind="main" busy={importBusy} onClick={() => void handleImportVoice()} disabled={importBusy || !importFile || !importName.trim()}>Import voice</Button>
        {importMsg && <Note kind={importMsg.kind === 'ok' ? 'good' : 'error'}>{importMsg.text}</Note>}
      </div>
      </>)}

      {ttsTab === 'cloud' && (<>
      <div className="card space-y-3">
        <h3 className="t-title mb-1.5">Hume API key</h3>
        <p className="t-desc mb-3.5">Cloud voices need a Hume key. It stays on this Mac.</p>
        <p className="t-desc mt-1.5">
          <a href="https://platform.hume.ai/settings/keys" target="_blank" rel="noopener noreferrer" className="link">Get a key <Icon name="external" small /></a>
          {' · '}
          <a href="https://platform.hume.ai/sign-up" target="_blank" rel="noopener noreferrer" className="link">Sign up <Icon name="external" small /></a>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {humeKeySet ? (
            <>
              <span className="t-desc">Key set.</span>
              <Button kind="danger" small onClick={() => setAsking('hume')}>Clear key</Button>
            </>
          ) : (
            <>
              <input
                type="password"
                aria-label="Hume API key"
                value={humeKeyInput}
                onChange={(e) => setHumeKeyInput(e.target.value)}
                placeholder="Paste Hume API key"
                className="flex-1 min-w-0"
              />
              <Button kind="main" busy={humeKeyBusy} onClick={() => void handleSetHumeKey()} disabled={humeKeyBusy || !humeKeyInput.trim()}>Save key</Button>
            </>
          )}
        </div>
        {asking === 'hume' && (
          <Question ask="Clear the Hume key? Cloud voices stop until you add one." yes="Clear key" onYes={() => void handleClearHumeKey()} onCancel={() => setAsking(null)} />
        )}
        {humeKeyMsg && <Note kind={humeKeyMsg.kind === 'ok' ? 'good' : 'error'}>{humeKeyMsg.text}</Note>}
      </div>

      <div className="card space-y-3">
        <h3 className="t-title">Voice {savedMark('cloud_voice')}</h3>
        {!humeKeySet ? (
          <p className="t-desc">Add a Hume key to see the voices.</p>
        ) : humeVoicesLoading ? (
          <Loading />
        ) : humeVoicesError ? (
          <LoadFailed what="the Hume voices" error={humeVoicesError} onRetry={() => void refreshHumeVoices()} />
        ) : (
          <div className="flex items-center gap-2">
            <Select aria-label="Cloud voice" value={cloudVoice} onChange={(e) => {
                const selected = humeVoices.find((v) => v.id === e.target.value);
                setCloudVoice(e.target.value);
                if (selected) {
                  setCloudVoiceProvider(selected.provider);
                  void saveSetting('voice.cloud_voice_provider', selected.provider, 'cloud_voice');
                }
                void saveSetting('voice.cloud_voice', e.target.value, 'cloud_voice');
              }} className="flex-1 min-w-0">
              <option value="">Pick a voice</option>
              {humeVoices.map((v) => (
                <option key={`${v.provider}:${v.id}`} value={v.id}>
                  {v.name} {v.provider === 'CUSTOM_VOICE' ? '· custom' : ''}
                </option>
              ))}
            </Select>
            <Button busy={clip.busy} disabled={!cloudVoice} onClick={() => void clip.play(() => api.fetchCloudVoicePreview({
              voice: cloudVoice, voiceProvider: cloudVoiceProvider, description: cloudDescription.trim() || undefined, speed: cloudSpeed,
            }))}>Preview</Button>
          </div>
        )}
        {clip.error && <Note kind="error">{clip.error}</Note>}
        <Field label={<>Speaking style {savedMark('cloud_desc')}</>} help={`An agent can change it for one reply. ${cloudDescription.length} / 500`}>
          <textarea
            aria-label="Speaking style"
            value={cloudDescription}
            onChange={(e) => setCloudDescription(e.target.value.slice(0, 500))}
            onBlur={() => void saveSetting('voice.cloud_voice_description', cloudDescription, 'cloud_desc')}
            placeholder="Speak warmly and conversationally."
          />
        </Field>
        {speedField('cloud_speed', 'voice.cloud_speed', cloudSpeed, setCloudSpeed, 0.8)}
      </div>
      </>)}

      <div className="card">
        <h3 className="t-title">Conversation {savedMark('vad', 'barge', 'sfx', 'wake')}</h3>
        <div>
          <Row name="Patience" help={patience?.hint}>
            <Choice label="Turn-taking patience" value={vad} options={VAD_OPTIONS.map((o) => ({ v: o.id, l: o.label, tip: o.hint }))}
              onChange={(v) => { setVad(v); void saveSetting('voice.vad_sensitivity', v, 'vad'); }} />
          </Row>
          <SwitchRow name="Voice interruption" label="Allow voice to interrupt the agent"
            help="Talking over your agent stops its reply, on the dashboard and on calls. Headphones work best, or the mic may hear the agent."
            on={bargeInEnabled} onChange={toggle('barge', 'voice.barge_in_enabled', setBargeInEnabled)} />
          <SwitchRow name="Sound effects" label="Play voice mode sound effects" help="Chimes when voice mode wakes, sleeps and sends your message."
            on={soundEffectsEnabled} onChange={toggle('sfx', 'voice.sound_effects_enabled', setSoundEffectsEnabled)} />
          <SwitchRow name="Wake word" label="Enable wake word" help="Voice mode waits for your phrase before it sends speech. Listening all the time uses more of your Mac's processor."
            on={wakeWordEnabled} onChange={toggle('wake', 'voice.wake_word_enabled', setWakeWordEnabled)}>
            {textField('Wake phrase', 'voice.wake_phrase', wakePhrase, setWakePhrase, defaultWakePhrase)}
            {textField('Sleep phrase (puts it back to sleep)', 'voice.sleep_phrase', sleepPhrase, setSleepPhrase, 'stop listening')}
          </SwitchRow>
        </div>
      </div>

      <div className="card">
        <h3 className="t-title">Speech-to-text model {savedMark('stt')}</h3>
        {models && models.whisperBinaryAvailable === false && (
          <Note kind="warn">
            Whisper models are greyed out until you run <code className="t-value break-all">brew install whisper-cpp</code> in Terminal.
          </Note>
        )}
        <div>
          {models?.moonshine && sttRow('moonshine', { ...models.moonshine, id: 'moonshine-base' }, false)}
          {models?.whisper.map((m) => sttRow('whisper', m, models.whisperBinaryAvailable === false))}
        </div>
        {models && models.freeDiskMb >= 0 && <p className="t-desc">{(models.freeDiskMb / 1024).toFixed(1)} GB free.</p>}
      </div>

      {local && (
        <div className="card">
          <h3 className="t-title">Text-to-speech model</h3>
          <Row
            name="Phonon"
            help={local.installed
              ? `${formatBytes(local.bytes)} on disk${models?.phononLoaded ? ' · in memory' : ''}`
              : 'About 72 MB · downloads at your first voice session'}
            control={!local.installed && (
              <Button small busy={installing === localKey} onClick={() => startDownload('phonon', local.id, 0)}>Download</Button>
            )}
          >
            {local.installed || downloads[localKey] ? (<>
              {local.installed && <p className="t-desc">The backup voice: it speaks when a cloud voice fails, so it stays installed.</p>}
              {downloads[localKey] && progress(downloads[localKey])}
            </>) : null}
          </Row>
          <p className="t-desc">
            Phonon by Gradium, built on Kyutai&apos;s <a href="https://kyutai.org" target="_blank" rel="noopener noreferrer" className="link">Mimi and Pocket TTS</a>.
            {models && models.totalDiskBytes > 0 && ` All voice models: ${formatBytes(models.totalDiskBytes)}.`}
          </p>
        </div>
      )}
      </div>
      {installError && <Note kind="error">{installError}</Note>}
    </div>
  );
};
