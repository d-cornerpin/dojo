// ── Settings → The platform-wide capability model cards, shared by the Models and Sensei tabs.
// They belong to neither tab, so both import them; their private price formatters live here.

import { useGuardedLoad } from '../../lib/load-guard';
import { useState, useEffect, useRef } from 'react';
import { SETTINGS_CARDS, type Model } from '@dojo/shared';
import * as api from '../../lib/api';
import { useToast } from '../../hooks/useToast';
import { engineRoleId, loadEngineRoleIds } from '../../lib/engine-role-ids';
import { formatDate } from '../../lib/dates';
import { AgentModelOption } from '../AgentModelOption';
import { isListedAgentModel } from '../../lib/role-models';


// Platform-wide fallback vision pick: which vision-capable model takes over when the calling
// agent's own model can't see, anywhere the engine routes an image through a vision model.

// Cost text for a per-token rate: > 0 → "$X / M", exactly 0 → "Free", null → null (none known).
const formatTokenPrice = (n: number | null): string | null => {
  if (n === null || typeof n !== 'number') return null;
  if (n === 0) return 'Free';
  return `$${n}/M`;
};

// Per-unit price text: null or invalid → null, 0 → "Free"; characters are priced per 1k
// because per-character rates would render as fractions of a cent.
const formatUnitPrice = (
  n: number | null,
  unit: 'megapixel' | 'second' | 'character' | 'minute' | 'item',
): string | null => {
  if (n === null || typeof n !== 'number') return null;
  if (n === 0) return 'Free';
  switch (unit) {
    case 'megapixel': return `$${n}/MP`;
    case 'second':    return `$${n}/second`;
    case 'minute':    return `$${n}/minute`;
    case 'character': return `$${n * 1000} / 1k chars`;
    case 'item':      return `$${n}/item`;
  }
};

const ModelCostLine = ({ model }: { model: Model | null }) => {
  if (!model) return null;

  // Non-token units: costPerUnit, with costPerMegapixel as a fallback for
  // older image-gen rows that only carry the megapixel field.
  if (model.pricingUnit !== 'token') {
    const value = model.costPerUnit ?? model.costPerMegapixel;
    const label = formatUnitPrice(value, model.pricingUnit);
    if (label === null) {
      return (
        <p className="fhelp">No price is listed for this model.</p>
      );
    }
    return (
      <p className="fhelp">Cost: {label}</p>
    );
  }

  // Token: separate input and output rates.
  const inLabel = formatTokenPrice(model.inputCostPerM);
  const outLabel = formatTokenPrice(model.outputCostPerM);
  if (inLabel === null && outLabel === null) {
    return (
      <p className="fhelp">No price listed.</p>
    );
  }
  return (
    <p className="fhelp">Cost: {[inLabel !== null && `${inLabel} in`, outLabel !== null && `${outLabel} out`].filter(Boolean).join(' · ')}</p>
  );
};

// Generic platform-capability picker: a dropdown over enabled models matching the capability,
// Save/Clear, an invalid-saved-pick warning, a cost line; `extraOptions` adds free local entries.
interface ExtraOption {
  id: string;
  label: string;
  costLine?: React.ReactNode;
}
export const CapabilityModelCard = ({
  title,
  description,
  settingKey,
  capability,
  matchFn,
  models,
  extraOptions = [],
}: {
  title: string;
  description: string;
  settingKey: string;
  capability?: string;
  // When provided, picks matching models instead of the capability tag, so a card
  // can match e.g. "any text-capable model" rather than one tag.
  matchFn?: (m: Model) => boolean;
  models: Model[];
  extraOptions?: ExtraOption[];
}) => {
  const [selectedId, setSelectedId] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const toast = useToast();
  // A failed read is "could not load", not "no model chosen": Save and Clear write over the stored pick.
  const load = useGuardedLoad<string | null>(settingKey, async (key) => {
    const r = await api.getSetting(key);
    return r.ok ? { ok: true as const, data: r.data.value } : r;
  });
  const storedPick = load.data;

  const matchingModels = models.filter(m => m.isEnabled && (matchFn ? matchFn(m) : !!capability && m.capabilities.includes(capability)));
  const hasAnyOption = matchingModels.length > 0 || extraOptions.length > 0;

  useEffect(() => { if (load.status === 'ready') setSelectedId(storedPick ?? ''); }, [load.status, storedPick]);

  const handleSave = async () => {
    setSaving(true);
    const res = await api.setSetting(settingKey, selectedId);
    setSaving(false);
    if (!res.ok) { toast.error(res.error ?? 'The model could not be saved.'); return; }   // e.g. the memory-fit refusal
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  const handleClear = async () => {
    setSaving(true);
    const res = await api.setSetting(settingKey, '');
    setSaving(false);
    if (!res.ok) { toast.error(res.error ?? 'The model could not be cleared.'); return; }   // e.g. a memory-fit refusal
    setSelectedId('');
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  if (load.status !== 'ready') return load.status === 'loading' ? <div className="tile loading-state">Loading...</div> : <div className="note--bad" role="alert">Could not load this model setting, so it can&apos;t be changed right now. Nothing has been changed.{' '}<button type="button" className="btn btn--sm" onClick={load.reload}>Retry</button></div>;

  const isExtra = extraOptions.some(o => o.id === selectedId);
  const selectedModel = matchingModels.find(m => m.id === selectedId) ?? null;
  const configuredButInvalid = selectedId !== '' && !isExtra && !selectedModel;
  const selectedExtra = extraOptions.find(o => o.id === selectedId) ?? null;

  return (
    <div className="tile space-y-4">
      <div>
        <div className="scard__title">{title}</div>
        <p className="scard__desc">{description}</p>
      </div>

      {!hasAnyOption ? (
        <div className="note--warn">No model for this is turned on. Turn one on above.</div>
      ) : !selectedId ? (
        <div className="note--warn">No model picked yet.</div>
      ) : configuredButInvalid ? (
        <div className="note--warn">The saved model is gone. Pick another.</div>
      ) : null}

      {hasAnyOption && (
        <>
          <div>
            <label className="flabel">Model</label>
            <select
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
              className="finput field--select"
            >
              <option value="">(none)</option>
              {extraOptions.length > 0 && (
                <optgroup label="Local">
                  {extraOptions.map((o) => (
                    <option key={o.id} value={o.id}>{o.label}</option>
                  ))}
                </optgroup>
              )}
              {matchingModels.length > 0 && (
                <optgroup label={extraOptions.length > 0 ? 'Cloud' : ''}>
                  {matchingModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.apiModelId})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            {selectedExtra
              ? (selectedExtra.costLine ?? (
                  <p className="fhelp">Free, runs on this Mac.</p>
                ))
              : <ModelCostLine model={selectedModel} />}
          </div>

          <div className="srow">
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="btn btn--primary btn--sm"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
            {selectedId && (
              <button
                type="button"
                onClick={handleClear}
                disabled={saving}
                className="btn btn--sm"
              >
                Clear
              </button>
            )}
            {saved && <span className="fhelp">Saved</span>}
          </div>
        </>
      )}
    </div>
  );
};

// Thin wrappers: each pins the generic card's title, description, setting key and capability;
// one card per capability, so a new one is a call site, not a copy.
export const FallbackVisionModelCard = ({ models }: { models: Model[] }) => (
  <CapabilityModelCard
    title={SETTINGS_CARDS.fallbackVision.title}
    description="Looks at pictures when your agent's own model can't see."
    settingKey="dojo_fallback_vision_model_id"
    capability="vision"
    models={models}
  />
);

export const ImageGenModelCard = ({ models }: { models: Model[] }) => (
  <CapabilityModelCard
    title={SETTINGS_CARDS.imageModel.title}
    description="Makes pictures for your agents."
    settingKey="dojo_image_gen_model_id"
    capability="image_generation"
    models={models}
  />
);

export const VideoGenModelCard = ({ models }: { models: Model[] }) => (
  <CapabilityModelCard
    title={SETTINGS_CARDS.videoModel.title}
    description="Makes video. It can take a few minutes."
    settingKey="dojo_video_gen_model_id"
    capability="video_generation"
    models={models}
  />
);

export const AudioGenModelCard = ({ models }: { models: Model[] }) => (
  <CapabilityModelCard
    title={SETTINGS_CARDS.ttsModel.title}
    description="Reads text aloud on request. Talking live is set in Voice."
    settingKey="dojo_audio_gen_model_id"
    capability="audio_generation"
    models={models}
  />
);

export const MusicGenModelCard = ({ models }: { models: Model[] }) => (
  <CapabilityModelCard
    title={SETTINGS_CARDS.musicModel.title}
    description="Makes music and sound effects."
    settingKey="dojo_music_gen_model_id"
    capability="music_generation"
    models={models}
  />
);

// Transcription offers two local engines (Whisper, Moonshine) outside the models
// table, free on this machine, via `extraOptions`.
export const TranscriptionModelCard = ({ models }: { models: Model[] }) => (
  <CapabilityModelCard
    title={SETTINGS_CARDS.transcriptionModel.title}
    description="Turns audio into text."
    settingKey="dojo_transcription_model_id"
    capability="transcription"
    models={models}
    extraOptions={[
      { id: 'local:whisper', label: 'Whisper (on this Mac)' },
      { id: 'local:moonshine', label: 'Moonshine (on this Mac, default)' },
    ]}
  />
);

type HealerCfg = Awaited<ReturnType<typeof api.getHealerConfig>> extends infer R ? (R extends { ok: true; data: infer D } ? D : never) : never;

export const HealerCard = ({ models }: { models: Model[] }) => {
  // Read before shown: a failed read must not look like the defaults (auto model, 04:00, active).
  // Save writes what is on screen, and could switch a Healer set to monitor or off back on.
  const load = useGuardedLoad<HealerCfg>('healer', () => api.getHealerConfig());
  if (load.status === 'loading') return <div className="tile loading-state">Loading...</div>;
  if (load.status === 'failed') return <div className="note--bad" role="alert">Could not load the Healer settings, so it can&apos;t be changed right now. Nothing has been changed.{' '}<button type="button" className="btn btn--sm" onClick={load.reload}>Retry</button></div>;
  return <HealerEditor models={models} config={load.data!} refresh={load.refresh} />;
};

const HealerEditor = ({ models, config, refresh }: { models: Model[]; config: HealerCfg; refresh: () => Promise<void> }) => {
  const [healerModelId, setHealerModelId] = useState(config.modelId ?? '');
  const [healerTime, setHealerTime] = useState(config.healerTime);
  const [healerMode, setHealerMode] = useState<'active' | 'monitor'>(config.healerMode);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [running, setRunning] = useState(false);
  const [lastDiagnostic, setLastDiagnostic] = useState<api.HealerDiagnostic | null>(null);
  const [sendingReport, setSendingReport] = useState(false);
  // provider-isolation flags, read with the config; the save path re-reads them for the banner.
  const providerSharedWithPrimary = config.providerSharedWithPrimary ?? false;
  const primaryProviderName = config.primaryProviderName ?? null;
  const toast = useToast();
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  useEffect(() => {
    api.getHealerDiagnostic().then((diagResult) => {
      if (diagResult.ok && diagResult.data) setLastDiagnostic(diagResult.data);
    });
  }, []);

  const handleSave = async () => {
    setSaving(true);
    const result = await api.updateHealerConfig({
      modelId: healerModelId || undefined,
      healerTime,
      healerMode,
    });
    if (result.ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      // reload so the provider-isolation banner reflects the new pick without a page refresh.
      await refresh();
    } else toast.error(result.error ?? 'The Healer settings could not be saved.');   // e.g. the 64K floor or the memory fit
    setSaving(false);
  };

  const handleRunNow = async () => {
    setRunning(true);
    const result = await api.triggerHealerRun();
    if (result.ok) {
      // Wait until the Healer finishes, matched BY CONFIGURED ID (never a name or a guess). No count: it
      // follows the Healer's own status until it is not working, or the card goes away.
      if (result.data.llmTriggered) {
        await loadEngineRoleIds();
        const healerAgentId = engineRoleId('healer');
        while (healerAgentId && mounted.current) {
          await new Promise(r => setTimeout(r, 5000));
          const agents = await api.getAgents();
          if (agents.ok && !agents.data.some((a: { id: string; status: string }) => a.id === healerAgentId && a.status === 'working')) break;
        }
      }
      const diagResult = await api.getHealerDiagnostic();
      if (diagResult.ok && diagResult.data) setLastDiagnostic(diagResult.data);
      toast.success('Healing cycle complete');
    } else {
      toast.error(result.error ?? 'Healing cycle failed');
    }
    setRunning(false);
  };

  const handleSendReport = async () => {
    setSendingReport(true);
    const result = await api.sendHealerReport();
    if (result.ok) {
      toast.success('Report sent');
    } else if (result.error === 'NO_EMAIL_CONFIGURED') {
      toast.error('Nothing was sent. Connect a Google or Microsoft account for your agent in Settings → Channels.');
    } else if (result.error === 'NO_OWNER_MAILBOX') {
      toast.error('Nothing was sent. Connect your own Google or Microsoft account in Settings → Channels.');
    } else {
      toast.error(result.error ?? 'The report could not be sent.');
    }
    setSendingReport(false);
  };


  return (
    <div className="tile space-y-4">
      <div>
        <div className="scard__title">Healing</div>
        <p className="scard__desc">Fixes small problems daily and asks before big ones, on the Vitals page.</p>
      </div>

      <div>
        <label className="flabel">Healer model</label>
        <select
          value={healerModelId}
          onChange={(e) => setHealerModelId(e.target.value)}
          className="finput field--select"
        >
          <option value="">Auto (first mid-tier model)</option>
          {models.filter(isListedAgentModel).map((m) => <AgentModelOption key={m.id} model={m} label={`${m.name} (${m.apiModelId})`} />)}
        </select>
        <p className="fhelp">A mid-tier model is enough.</p>
        {/* The Healer's point is being on a different provider than the main agent,
            so it can still step in when the main provider goes down. */}
        {providerSharedWithPrimary && primaryProviderName && (
          <div className="note--warn mt-3 break-words">
            Your main agent and Healer both use {primaryProviderName}. If it goes down, both stop. Give one a different service.
          </div>
        )}
      </div>

      <div>
        <label className="flabel">Healing time</label>
        <input
          type="time"
          value={healerTime}
          onChange={(e) => setHealerTime(e.target.value)}
          className="finput"
        />
        <div className="fhelp">Default 4:00 AM, after the Dreamer.</div>
      </div>

      <div>
        <label className="flabel">Mode</label>
        <div className="space-y-2">
          {([
            { value: 'active' as const, label: 'Active', desc: 'Fixes routine problems and asks before the rest.' },
            { value: 'monitor' as const, label: 'Monitor', desc: 'Only reports. Fixes nothing.' },
          ]).map((option) => (
            <label key={option.value} className="flex items-start gap-2 cursor-pointer">
              <input
                type="radio"
                name="healerMode"
                value={option.value}
                checked={healerMode === option.value}
                onChange={() => setHealerMode(option.value)}
                className="mt-1 accent-cp-amber"
              />
              <div>
                <span className="text-sm text-ui/70">{option.label}</span>
                <p className="fhelp" style={{ marginTop: 0 }}>{option.desc}</p>
              </div>
            </label>
          ))}
        </div>
      </div>

      <div className="srow flex-wrap pt-2">
        <button type="button" onClick={handleSave} disabled={saving} className="btn btn--primary btn--sm">
          {saving ? 'Saving...' : 'Save'}
        </button>
        <button type="button" onClick={handleRunNow} disabled={running} className="btn btn--sm">
          {running ? 'Running...' : 'Run now'}
        </button>
        {saved && <span className="fhelp">Saved</span>}
      </div>

      <div>
        <button type="button" onClick={handleSendReport} disabled={sendingReport} className="btn btn--sm">
          {sendingReport ? 'Sending...' : 'Email report'}
        </button>
        <p className="fhelp">Emails you what the Healer found and fixed, then starts a new log.</p>
      </div>

      {lastDiagnostic && (
        <p className="fhelp pt-2 border-t border-ui/[0.06]">
          Last check: {formatDate(lastDiagnostic.created_at)}
          {' · '}
          {[
            lastDiagnostic.critical_count > 0 && `${lastDiagnostic.critical_count} critical`,
            lastDiagnostic.warning_count > 0 && `${lastDiagnostic.warning_count} warnings`,
            lastDiagnostic.info_count > 0 && `${lastDiagnostic.info_count} notes`,
          ].filter(Boolean).join(', ') || 'All clear'}
        </p>
      )}
    </div>
  );
};
