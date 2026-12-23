// ── Settings → The shared model-row stack: the rows, their editors, the badges and the Ollama host/RAM row.
// Providers and Models tabs would import each other for these, a cycle; both depend on this instead.

import { useEffect, useState } from 'react';
import type { Provider, Model, GenerationParamSpec, VoiceOption } from '@dojo/shared';
import * as api from '../../lib/api';
import { useToast } from '../../hooks/useToast';
import { CollapseChevron } from '../CollapseToggle';
import { UnsetWindowNote, contextInputId } from './UnsetWindowNote';


export const ProviderModelGroup = ({
  provider,
  models,
  primaryModelId,
  onToggle,
  onPricingChange,
  browseSection,
}: {
  provider: Provider;
  models: Model[];
  primaryModelId: string | null;
  onToggle: (model: Model) => void;
  onPricingChange: () => void;
  browseSection?: React.ReactNode;
}) => {
  // Collapsed by default: long catalogs (OpenRouter etc.) make the page unwieldy
  // when every group expands on load, so the user clicks to drill in.
  const [open, setOpen] = useState(false);
  const enabledCount = models.filter(m => m.isEnabled).length;

  return (
    <div className="tile overflow-hidden">
      <button
        onClick={() => setOpen(!open)}
        className="w-full px-4 py-3 flex items-center justify-between text-sm font-medium text-ui/70 hover:bg-ui/[0.03] transition-colors"
      >
        <div className="flex items-center gap-2">
          <span className="break-words min-w-0">{provider.name}</span>
          <span className="text-xs text-ui/25">{enabledCount}/{models.length} on</span>
        </div>
        <CollapseChevron collapsed={!open} className="text-ui/40" />
      </button>
      {open && (
        <div className="px-4 pb-4 space-y-2">
          {provider.type === 'ollama' && (
            <OllamaHostRamRow provider={provider} onChange={onPricingChange} />
          )}
          {models.map(model => (
            <ModelRow
              key={model.id}
              model={model}
              providerType={provider.type}
              isPrimaryModel={model.id === primaryModelId}
              onToggle={() => onToggle(model)}
              onPricingChange={onPricingChange}
            />
          ))}
          {browseSection}
        </div>
      )}
    </div>
  );
};

// Detects localhost Ollama from the stored base URL, mirroring the server-side helper in
// services/num-ctx-calculator.ts so the UI shows auto-detected vs editable before any API call.
function isLocalOllamaBaseUrlClient(baseUrl: string | null): boolean {
  if (!baseUrl) return true; // default Ollama baseUrl is localhost
  const lower = baseUrl.toLowerCase();
  return (
    lower.includes('localhost') ||
    lower.includes('127.0.0.1') ||
    lower.includes('[::1]') ||
    lower.includes('0.0.0.0')
  );
}

// Ollama-only row for the host's RAM, which the num_ctx auto-sizer needs: localhost is
// auto-detected from the dojo host; for remote hosts the user types it and the server re-sizes.
const OllamaHostRamRow = ({ provider, onChange }: { provider: Provider; onChange: () => void }) => {
  const isLocal = isLocalOllamaBaseUrlClient(provider.baseUrl);
  const [ramInput, setRamInput] = useState(
    provider.hostRamGb === null ? '' : String(provider.hostRamGb),
  );
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    setError(null);
    const trimmed = ramInput.trim();
    let ramGb: number | null;
    if (trimmed === '') {
      ramGb = null;
    } else {
      const n = Number(trimmed);
      if (!Number.isFinite(n) || !Number.isInteger(n)) {
        setError('Must be a whole number');
        return;
      }
      if (n < 1 || n > 2048) {
        setError('Must be between 1 and 2048');
        return;
      }
      ramGb = n;
    }
    if (ramGb === provider.hostRamGb) return; // no change

    setSaving(true);
    const result = await api.updateProviderHostRam(provider.id, ramGb);
    setSaving(false);
    if (result.ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
      // onChange triggers a models reload so every card's recommended
      // num_ctx picks up the newly-computed value from the server.
      onChange();
    } else {
      setError(result.error ?? 'Save failed');
    }
  };

  if (isLocal) {
    return <p className="fhelp">Memory: read from this Mac.</p>;
  }

  return (
    <div className="glass-nested rounded-xl p-3 flex flex-wrap items-center gap-3 text-xs">
      <label className="flabel" style={{ marginBottom: 0 }}>Memory (GB)</label>
      <div className="w-24">
        <input
          type="number"
          step="1"
          min="1"
          max="2048"
          placeholder="GB"
          aria-label="Memory of that machine in GB"
          value={ramInput}
          onChange={(e) => setRamInput(e.target.value)}
          onBlur={handleSave}
          disabled={saving}
          className="finput disabled:opacity-60"
        />
      </div>
      {saved && <span className="fhelp">Saved</span>}
      {error && <span className="note--bad">{error}</span>}
      {!saved && !error && provider.hostRamGb === null && (
        <span className="fhelp">Set it to get a suggested context size.</span>
      )}
    </div>
  );
};

export const CAPABILITIES: ReadonlyArray<{ key: string; label: string; title: string }> = [
  { key: 'tools', label: 'Tools', title: 'Can use tools' },
  { key: 'vision', label: 'Vision', title: 'Can look at pictures' },
  { key: 'thinking', label: 'Thinking', title: 'Can think before answering' },
  { key: 'image_generation', label: 'Images', title: 'Makes pictures' },
  { key: 'video_generation', label: 'Video', title: 'Makes video' },
  { key: 'audio_generation', label: 'Speech', title: 'Reads text aloud' },
  { key: 'music_generation', label: 'Music', title: 'Makes music and sound effects' },
  { key: 'transcription', label: 'Transcription', title: 'Turns audio into text' },
];
// Shown on a model, never offered as a choice: an embedding model is not one an owner tags.
const EMBEDDING = { key: 'embedding', label: 'Embedding', title: 'For search, not for chat' };

export type PricingUnit = 'token' | 'megapixel' | 'second' | 'character' | 'minute' | 'item';

export const PRICE_UNITS: Record<PricingUnit, { label: string; inputLabel: string; hint: string }> = {
  token: { label: 'Token', inputLabel: '$/M', hint: 'Per million tokens. 0 is free; blank is unknown.' },
  megapixel: { label: 'Megapixel', inputLabel: '$/MP', hint: 'Per megapixel of picture.' },
  second: { label: 'Second', inputLabel: '$/sec', hint: 'Per second of video or audio.' },
  character: { label: 'Character', inputLabel: '$/char', hint: 'Per character of text.' },
  minute: { label: 'Minute', inputLabel: '$/min', hint: 'Per minute of audio.' },
  item: { label: 'Item', inputLabel: '$/item', hint: 'Per song, picture or clip.' },
};

/** Token always; each other unit only when the matching ability is on. */
export const priceUnitsFor = (capabilities: ReadonlySet<string>): PricingUnit[] => {
  const has = (c: string) => capabilities.has(c);
  const media = has('video_generation') || has('audio_generation') || has('music_generation');
  const units: PricingUnit[] = ['token'];
  if (has('image_generation')) units.push('megapixel');
  if (media) units.push('second');
  if (has('audio_generation')) units.push('character');
  if (has('transcription')) units.push('minute');
  if (has('image_generation') || media) units.push('item');
  return units;
};

const CapabilityBadges = ({ capabilities }: { capabilities: string[] }) => {
  const known = [...CAPABILITIES, EMBEDDING].filter(c => capabilities.includes(c.key));
  if (known.length === 0) return <span className="fhelp">Abilities unknown</span>;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {known.map(c => <span key={c.key} title={c.title} className="pill">{c.label}</span>)}
    </div>
  );
};

export const ModelRow = ({
  model,
  providerType,
  isPrimaryModel,
  onToggle,
  onPricingChange,
}: {
  model: Model;
  providerType: string;
  isPrimaryModel: boolean;
  onToggle: () => void;
  onPricingChange: () => void;
}) => {
  const toast = useToast();
  const [inputCost, setInputCost] = useState(String(model.inputCostPerM ?? 0));
  const [outputCost, setOutputCost] = useState(String(model.outputCostPerM ?? 0));
  const [unitCost, setUnitCost] = useState(
    model.costPerUnit === null || model.costPerUnit === undefined
      ? (model.costPerMegapixel === null || model.costPerMegapixel === undefined
        ? ''
        : String(model.costPerMegapixel))
      : String(model.costPerUnit),
  );
  const [pricingUnit, setPricingUnit] = useState<PricingUnit>(model.pricingUnit ?? 'token');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const supportsVideoGen = model.capabilities.includes('video_generation');
  const supportsAudioGen = model.capabilities.includes('audio_generation');
  const availableUnits = priceUnitsFor(new Set(model.capabilities));
  const showUnitToggle = availableUnits.length > 1;

  // Local optimistic state for the thinking toggle. Mirrors the prop but
  // flips instantly on click while the PATCH is in flight.
  const [thinkingEnabled, setThinkingEnabled] = useState(model.thinkingEnabled);
  const supportsThinking = model.capabilities.includes('thinking');
  // The level selector beside the toggle: shown only when the server says this model's wire
  // takes levels; `thinkingLevels` comes from the model contract, none means no selector.
  const thinkingLevels = model.thinkingLevels ?? [];
  const [thinkingLevel, setThinkingLevel] = useState<string>(model.thinkingLevel ?? 'high');

  // Inline capability editor: the user overwrites probed capabilities directly, for when a
  // provider doesn't advertise a new SKU's true output modality (e.g. audio_generation).
  const [editingCaps, setEditingCaps] = useState(false);
  const [draftCaps, setDraftCaps] = useState<Set<string>>(new Set(model.capabilities));
  const [savingCaps, setSavingCaps] = useState(false);
  const capsChanged =
    editingCaps && (
      draftCaps.size !== model.capabilities.length ||
      model.capabilities.some(c => !draftCaps.has(c))
    );
  const handleCapsSave = async () => {
    setSavingCaps(true);
    const result = await api.updateModelCapabilities(model.id, Array.from(draftCaps));
    setSavingCaps(false);
    if (result.ok) {
      setEditingCaps(false);
      onPricingChange(); // reload models so badges + downstream pickers refresh
    } else {
      toast.error(result.error ?? 'The abilities could not be saved.');
    }
  };
  const handleCapsCancel = () => {
    setDraftCaps(new Set(model.capabilities));
    setEditingCaps(false);
  };

  // Ollama-only per-model num_ctx: the box shows `override ?? recommended`; typing sets an
  // override, the reset button restores the RAM-aware recommendation.
  const isOllama = providerType === 'ollama';
  const effectiveNumCtx =
    model.numCtxOverride ?? model.numCtxRecommended ?? null;
  const [numCtxInput, setNumCtxInput] = useState(
    effectiveNumCtx === null ? '' : String(effectiveNumCtx),
  );
  const [ctxSaving, setCtxSaving] = useState(false);
  const [ctxSaved, setCtxSaved] = useState(false);
  const [ctxError, setCtxError] = useState<string | null>(null);

  // Parse the per-unit cost input. Empty string → null (unknown).
  const parsedUnit = unitCost.trim() === '' ? null : Number(unitCost);
  const currentSavedUnitValue = model.costPerUnit ?? model.costPerMegapixel ?? null;
  const unitHasChanges = parsedUnit !== currentSavedUnitValue;
  const tokenHasChanges =
    Number(inputCost) !== (model.inputCostPerM ?? 0) ||
    Number(outputCost) !== (model.outputCostPerM ?? 0);
  const hasChanges =
    pricingUnit !== (model.pricingUnit ?? 'token') ||
    (pricingUnit === 'token' ? tokenHasChanges : unitHasChanges);

  const handleSave = async () => {
    setSaving(true);
    const payload: Parameters<typeof api.updateModelPricing>[1] = {
      pricingUnit,
    };
    if (pricingUnit === 'token') {
      payload.inputCostPerM = Number(inputCost) || 0;
      payload.outputCostPerM = Number(outputCost) || 0;
    } else {
      // null is meaningful (unknown), so send it through explicitly.
      payload.costPerUnit = parsedUnit;
    }
    const result = await api.updateModelPricing(model.id, payload);
    if (result.ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
      onPricingChange();
    } else {
      toast.error(result.error ?? 'The price could not be saved.');
    }
    setSaving(false);
  };

  const handleUnitToggle = async (next: PricingUnit) => {
    if (next === pricingUnit) return;
    const prev = pricingUnit;
    setPricingUnit(next);
    // Persist the mode change immediately so the model is consistent
    // even if the user navigates away without typing a new number.
    setSaving(true);
    const result = await api.updateModelPricing(model.id, { pricingUnit: next });
    if (result.ok) {
      onPricingChange();
    } else {
      setPricingUnit(prev);
      toast.error(result.error ?? 'The price unit could not be changed.');
    }
    setSaving(false);
  };

  const handleThinkingToggle = async () => {
    const next = !thinkingEnabled;
    setThinkingEnabled(next); // optimistic
    const result = await api.updateModelThinking(model.id, next);
    if (!result.ok) {
      setThinkingEnabled(!next); // roll back
      toast.error(result.error ?? 'Could not change thinking.');
    } else {
      onPricingChange();
    }
  };

  const handleThinkingLevel = async (next: string) => {
    const prev = thinkingLevel;
    setThinkingLevel(next); // optimistic
    const result = await api.updateModelThinkingLevel(model.id, next);
    if (!result.ok) {
      setThinkingLevel(prev); // roll back
      toast.error(result.error ?? 'Could not change the thinking level');
    } else {
      onPricingChange();
    }
  };

  const handleNumCtxSave = async () => {
    setCtxError(null);
    const trimmed = numCtxInput.trim();

    // Empty input means "use the recommendation" (clears any override); a typed value that
    // equals the recommendation exactly is the same thing, so it saves as no override too.
    let override: number | null;
    if (trimmed === '') {
      override = null;
    } else {
      const n = Number(trimmed);
      if (!Number.isFinite(n) || !Number.isInteger(n)) {
        setCtxError('Must be a whole number');
        return;
      }
      if (n < 512 || n > 2_097_152) {
        setCtxError('Must be between 512 and 2097152');
        return;
      }
      override = n === model.numCtxRecommended ? null : n;
    }

    if (override === model.numCtxOverride) return; // no change

    setCtxSaving(true);
    const result = await api.updateModelNumCtx(model.id, override);
    setCtxSaving(false);
    if (result.ok) {
      setCtxSaved(true);
      setTimeout(() => setCtxSaved(false), 1500);
      onPricingChange();
    } else {
      setCtxError(result.error ?? 'Save failed');
    }
  };

  const handleNumCtxReset = async () => {
    setCtxError(null);
    // Restore the box to the recommendation (or empty if no recommendation).
    setNumCtxInput(
      model.numCtxRecommended === null ? '' : String(model.numCtxRecommended),
    );
    if (model.numCtxOverride === null) return; // nothing to clear server-side
    setCtxSaving(true);
    const result = await api.updateModelNumCtx(model.id, null);
    setCtxSaving(false);
    if (result.ok) {
      setCtxSaved(true);
      setTimeout(() => setCtxSaved(false), 1500);
      onPricingChange();
    } else {
      setCtxError(result.error ?? 'Reset failed');
    }
  };

  return (
    <div className="tile">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="min-w-0 break-words">
          <h3 className="scard__title">
            {model.name}
            {isPrimaryModel && <span className="fhelp"> (main agent&apos;s model)</span>}
          </h3>
          <p className="fhelp">
            {model.apiModelId}
            {model.contextWindow ? ` | ${Math.round(model.contextWindow / 1000)}k context` : ''}
            <UnsetWindowNote model={model} />
          </p>
          {editingCaps ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              {CAPABILITIES.map((cap) => {
                const checked = draftCaps.has(cap.key);
                return (
                  <button
                    key={cap.key}
                    type="button"
                    aria-pressed={checked}
                    onClick={() => {
                      const next = new Set(draftCaps);
                      if (checked) next.delete(cap.key);
                      else next.add(cap.key);
                      setDraftCaps(next);
                    }}
                    className={`btn btn--sm ${checked ? 'btn--primary' : ''}`}
                  >
                    {cap.label}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={handleCapsSave}
                disabled={savingCaps || !capsChanged}
                className="btn btn--sm"
              >
                {savingCaps ? 'Saving...' : 'Save'}
              </button>
              <button
                type="button"
                onClick={handleCapsCancel}
                disabled={savingCaps}
                className="link"
              >
                Cancel
              </button>
            </div>
          ) : (
            <div className="mt-1.5 flex items-center gap-2 flex-wrap">
              <CapabilityBadges capabilities={model.capabilities} />
              <button
                type="button"
                onClick={() => {
                  setDraftCaps(new Set(model.capabilities));
                  setEditingCaps(true);
                }}
                className="link"
                title="Fix what this model can do"
              >
                Edit
              </button>
            </div>
          )}
          {supportsThinking && (
            <label
              className="mt-2 inline-flex items-center gap-2 cursor-pointer select-none"
              title="Off asks the model to answer without thinking first. Works with Ollama and OpenRouter models."
            >
              <input
                type="checkbox"
                checked={thinkingEnabled}
                onChange={handleThinkingToggle}
                className="h-3.5 w-3.5 rounded border-ui/[0.15] bg-ui/[0.05] accent-amber-500 cursor-pointer"
              />
              <span className="text-[11px] text-ui/55">Enable thinking</span>
            </label>
          )}
          {supportsThinking && thinkingLevels.length > 0 && (
            <label
              className="mt-2 ml-3 inline-flex items-center gap-2 select-none"
              title="Low is quicker and cheaper. Max thinks longest."
            >
              <span className="text-[11px] text-ui/55">Thinking level</span>
              <select
                value={thinkingLevel}
                disabled={!thinkingEnabled}
                onChange={(e) => handleThinkingLevel(e.target.value)}
                className="rounded border border-ui/[0.15] bg-ui/[0.05] px-1.5 py-0.5 text-[11px] text-ui/70 disabled:opacity-40"
              >
                {thinkingLevels.map((lv) => (
                  <option key={lv} value={lv}>{lv.charAt(0).toUpperCase() + lv.slice(1)}</option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={model.isEnabled}
            aria-label={`Use ${model.name}`}
            onClick={onToggle}
            className={`switch ${model.isEnabled ? 'is-on' : ''}`}
          />
          <button
            onClick={async () => {
              if (!confirm(`Delete "${model.name}"? It is removed from the Dojo.`)) return;
              const result = await api.deleteModel(model.id);
              if (result.ok) {
                toast.success(`${model.name} deleted`);
                onPricingChange();
              } else {
                toast.error(result.error ?? 'Delete failed');
              }
            }}
            className="btn btn--sm btn--danger"
            title="Delete model"
            aria-label="Delete model"
          >
            ×
          </button>
        </div>
      </div>

      {showUnitToggle && (
        <div className="flex items-center gap-2 mb-2 flex-wrap">
          <span className="flabel" style={{ marginBottom: 0 }}>Priced by</span>
          <div className="tabs">
            {availableUnits.map((unit) => (
              <button
                key={unit}
                type="button"
                aria-pressed={pricingUnit === unit}
                onClick={() => handleUnitToggle(unit)}
                className={`tab${pricingUnit === unit ? ' is-active' : ''}`}
              >
                {PRICE_UNITS[unit].label}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="srow flex-wrap">
        {pricingUnit === 'token' ? (
          <>
            <label className="flabel" style={{ marginBottom: 0 }}>Input $/M</label>
            <input
              type="number"
              step="0.01"
              min="0"
              aria-label="Input $/M"
              value={inputCost}
              onChange={(e) => setInputCost(e.target.value)}
              onBlur={() => hasChanges && handleSave()}
              className="finput"
            />
            <label className="flabel" style={{ marginBottom: 0 }}>Output $/M</label>
            <input
              type="number"
              step="0.01"
              min="0"
              aria-label="Output $/M"
              value={outputCost}
              onChange={(e) => setOutputCost(e.target.value)}
              onBlur={() => hasChanges && handleSave()}
              className="finput"
            />
          </>
        ) : (
          <>
            <label className="flabel" style={{ marginBottom: 0 }} title={PRICE_UNITS[pricingUnit].hint}>
              {PRICE_UNITS[pricingUnit].inputLabel}
            </label>
            <input
              type="number"
              step="0.001"
              min="0"
              aria-label={PRICE_UNITS[pricingUnit].inputLabel}
              value={unitCost}
              onChange={(e) => setUnitCost(e.target.value)}
              onBlur={() => hasChanges && handleSave()}
              placeholder="unknown"
              className="finput"
            />
          </>
        )}
        {hasChanges && (
          <button type="button" onClick={handleSave} disabled={saving} className="btn btn--sm">
            {saving ? 'Saving...' : 'Save'}
          </button>
        )}
        {saved && <span className="fhelp">Saved</span>}
      </div>

      {/* Price-unknown hint: no rate on file (NULL, not an explicit 0), so usage bills at $0
          and never counts toward the budget, keeping a paid model with a failed lookup visible. */}
      {model.priceUnknown && (
        <p className="note--warn mt-2">
          Price unknown. Until you set one, it counts as $0 and not toward your budget.
        </p>
      )}

      {isOllama && (
        <div className="mt-3">
          <div className="srow flex-wrap">
            <label htmlFor={contextInputId(model.id)} className="flabel" style={{ marginBottom: 0 }}>
              Context
            </label>
            <input
              id={contextInputId(model.id)}
              type="number"
              step="1"
              min="512"
              max="2097152"
              placeholder={model.numCtxRecommended === null ? 'default' : ''}
              value={numCtxInput}
              onChange={(e) => setNumCtxInput(e.target.value)}
              onBlur={handleNumCtxSave}
              disabled={ctxSaving}
              className="finput disabled:opacity-60"
            />
            {model.numCtxRecommended !== null && (
              <button
                type="button"
                onClick={handleNumCtxReset}
                disabled={ctxSaving || (model.numCtxOverride === null && numCtxInput === String(model.numCtxRecommended))}
                className="link disabled:opacity-40"
                title={`Use the suggested ${model.numCtxRecommended.toLocaleString()} tokens`}
              >
                reset
              </button>
            )}
            {ctxSaved && <span className="fhelp">Saved</span>}
          </div>
          {ctxError && <p className="note--bad">{ctxError}</p>}
          <p className="fhelp">
            {model.numCtxOverride !== null
              ? 'Set by you.'
              : model.numCtxRecommended !== null
              ? `Suggested for your memory (about ${Math.round(model.numCtxRecommended / 1024)}k).`
              : 'Higher uses more memory.'}
          </p>
        </div>
      )}

      <ModelLimitsEditor model={model} onSaved={onPricingChange} showContext={!isOllama} />

      {supportsVideoGen && (
        <GenerationParamsEditor model={model} onSaved={onPricingChange} />
      )}

      {supportsAudioGen && (
        <VoiceCatalogEditor model={model} onSaved={onPricingChange} />
      )}
    </div>
  );
};

// Corrects our guessed max-output and context for manual providers; blank means let discovery decide.
// A guessed window small enough collapses the output budget, and a thinking model then answers empty.
const ModelLimitsEditor = ({ model, onSaved, showContext }: { model: Model; onSaved: () => void; showContext: boolean }) => {
  const [maxOut, setMaxOut] = useState(
    model.maxOutputTokens === null || model.maxOutputTokens === undefined ? '' : String(model.maxOutputTokens),
  );
  const [ctx, setCtx] = useState(
    model.contextWindow === null || model.contextWindow === undefined ? '' : String(model.contextWindow),
  );
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (
    field: 'maxOutputTokens' | 'contextWindow',
    raw: string,
    current: number | null | undefined,
  ) => {
    setError(null);
    const trimmed = raw.trim();
    const next = trimmed === '' ? null : Number(trimmed);
    if (next !== null && (!Number.isInteger(next) || next <= 0)) {
      setError('Enter a whole number, or leave blank');
      return;
    }
    if (next === (current ?? null)) return; // no change
    setSaving(true);
    const result = await api.updateModelLimits(model.id, { [field]: next });
    setSaving(false);
    if (result.ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
      onSaved();
    } else {
      setError(result.error ?? 'Save failed');
    }
  };

  return (
    <div className="mt-3">
      <div className="srow flex-wrap">
        <label
          className="flabel" style={{ marginBottom: 0 }}
          title="The longest reply. Too low can leave a thinking model with an empty reply."
        >
          Max reply
        </label>
        <input
          type="number"
          step="1"
          min="1"
          placeholder="auto"
          aria-label="Max reply in tokens"
          value={maxOut}
          onChange={(e) => setMaxOut(e.target.value)}
          onBlur={() => save('maxOutputTokens', maxOut, model.maxOutputTokens)}
          disabled={saving}
          className="finput disabled:opacity-60"
        />
        {showContext && <>
          <label
            htmlFor={contextInputId(model.id)}
            className="flabel" style={{ marginBottom: 0 }}
            title="How much it can read at once. Match your server's setting."
          >
            Context
          </label>
          <input
            type="number"
            step="1"
            min="1"
            id={contextInputId(model.id)}
            placeholder="auto"
            value={ctx}
            onChange={(e) => setCtx(e.target.value)}
            onBlur={() => save('contextWindow', ctx, model.contextWindow)}
            disabled={saving}
            className="finput disabled:opacity-60"
          />
        </>}
        {saved && <span className="fhelp">Saved</span>}
      </div>
      {error && <p className="note--bad">{error}</p>}
      <p className="fhelp">In tokens. Blank is automatic.</p>
    </div>
  );
};

// Per-model editor for the canonical generation params the agent must supply (video: duration /
// aspect_ratio / resolution), each mapped to accepted values plus its provider wire field.
type ParamFieldDraft = {
  accepted: boolean;
  values: string;   // comma-separated, edited as text
  min: string;
  max: string;
  default: string;
  wireField: string;
  wireType: 'string' | 'number';
};

const specToDraft = (spec: GenerationParamSpec): Record<string, ParamFieldDraft> => {
  const out: Record<string, ParamFieldDraft> = {};
  for (const [name, f] of Object.entries(spec)) {
    out[name] = {
      accepted: f.accepted,
      values: f.values.map((v) => String(v)).join(', '),
      min: f.min === undefined ? '' : String(f.min),
      max: f.max === undefined ? '' : String(f.max),
      default: String(f.default),
      wireField: f.wireField,
      wireType: f.wireType,
    };
  }
  return out;
};

export const GenerationParamsEditor = ({ model, onSaved }: { model: Model; onSaved: () => void }) => {
  const toast = useToast();
  const spec = model.generationParams;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, ParamFieldDraft>>(
    spec ? specToDraft(spec) : {},
  );
  // Keyed on the content: a reload brings the same saved spec back as a new object,
  // and that must not throw away what is half-typed.
  const specKey = JSON.stringify(spec ?? null);
  useEffect(() => {
    setDraft(spec ? specToDraft(spec) : {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specKey]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  if (!spec) {
    return (
      <p className="fhelp">Video settings are not ready yet. Restart the Dojo, then edit them here.</p>
    );
  }

  const paramNames = Object.keys(draft);

  const setField = (name: string, key: keyof ParamFieldDraft, value: string | boolean) => {
    setDraft((prev) => ({ ...prev, [name]: { ...prev[name], [key]: value } }));
  };

  const handleSave = async () => {
    // Rebuild a GenerationParamSpec from the draft: numbers are coerced when wireType is
    // number, otherwise kept as strings (the agent-facing enum is matched by string equality).
    const next: GenerationParamSpec = {};
    for (const [name, d] of Object.entries(draft)) {
      const isNumeric = d.wireType === 'number';
      const values = d.values
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .map((s) => (isNumeric ? Number(s) : s));
      const min = d.min.trim() === '' ? undefined : Number(d.min);
      const max = d.max.trim() === '' ? undefined : Number(d.max);
      const def = isNumeric && d.default.trim() !== '' && Number.isFinite(Number(d.default))
        ? Number(d.default)
        : d.default;
      next[name] = {
        accepted: d.accepted,
        values,
        ...(min !== undefined && Number.isFinite(min) ? { min } : {}),
        ...(max !== undefined && Number.isFinite(max) ? { max } : {}),
        default: def,
        wireField: d.wireField.trim(),
        wireType: d.wireType,
      };
    }
    setSaving(true);
    const result = await api.updateModelGenerationParams(model.id, next);
    setSaving(false);
    if (result.ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
      onSaved();
    } else {
      toast.error(result.error ?? 'The video settings could not be saved.');
    }
  };

  const handleReset = async () => {
    if (!confirm('Reset to the defaults? Your edits will be cleared.')) return;
    setSaving(true);
    const result = await api.updateModelGenerationParams(model.id, null);
    setSaving(false);
    if (result.ok) {
      onSaved();
    } else {
      toast.error(result.error ?? 'The video settings could not be reset.');
    }
  };

  return (
    <div className="mt-3 border-t border-ui/[0.08] pt-2.5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="text-[11px] text-ui/55 hover:text-ui/80 transition-colors flex items-center gap-1"
        title="The choices an agent has when it makes a video."
      >
        <span>{open ? '▾' : '▸'}</span>
        Generation parameters
      </button>
      {open && (
        <div className="mt-2 space-y-2 overflow-x-auto">
          <div className="grid grid-cols-[80px_1fr_52px_52px_64px_84px_70px] gap-1.5 text-[9px] uppercase tracking-wide text-ui/30 px-0.5">
            <span>Param</span>
            <span>Allowed values</span>
            <span>Min</span>
            <span>Max</span>
            <span>Default</span>
            <span>Wire field</span>
            <span>Wire type</span>
          </div>
          {paramNames.map((name) => {
            const d = draft[name];
            return (
              <div key={name} className="grid grid-cols-[80px_1fr_52px_52px_64px_84px_70px] gap-1.5 items-center">
                <label className="inline-flex items-center gap-1 text-[11px] text-ui/60" title="Untick to leave this out of the request to the model.">
                  <input
                    type="checkbox"
                    checked={d.accepted}
                    onChange={(e) => setField(name, 'accepted', e.target.checked)}
                    className="h-3 w-3 rounded border-ui/[0.15] bg-ui/[0.05] accent-amber-500"
                  />
                  <span className="break-all">{name}</span>
                </label>
                <input
                  type="text"
                  aria-label={`${name} values`}
                  value={d.values}
                  onChange={(e) => setField(name, 'values', e.target.value)}
                  placeholder="comma-separated; blank uses min and max"
                  className="glass-input text-[11px] font-mono"
                />
                <input
                  type="text"
                  aria-label={`${name} min`}
                  value={d.min}
                  onChange={(e) => setField(name, 'min', e.target.value)}
                  className="glass-input text-[11px] font-mono text-right"
                />
                <input
                  type="text"
                  aria-label={`${name} max`}
                  value={d.max}
                  onChange={(e) => setField(name, 'max', e.target.value)}
                  className="glass-input text-[11px] font-mono text-right"
                />
                <input
                  type="text"
                  aria-label={`${name} default`}
                  value={d.default}
                  onChange={(e) => setField(name, 'default', e.target.value)}
                  className="glass-input text-[11px] font-mono text-right"
                />
                <input
                  type="text"
                  aria-label={`${name} wireField`}
                  value={d.wireField}
                  onChange={(e) => setField(name, 'wireField', e.target.value)}
                  className="glass-input text-[11px] font-mono"
                />
                <select
                  value={d.wireType}
                  onChange={(e) => setField(name, 'wireType', e.target.value as 'string' | 'number')}
                  className="glass-input text-[11px]"
                >
                  <option value="string">string</option>
                  <option value="number">number</option>
                </select>
              </div>
            );
          })}
          <div className="srow flex-wrap pt-1">
            <button type="button" onClick={handleSave} disabled={saving} className="btn btn--sm">
              {saving ? 'Saving...' : 'Save'}
            </button>
            <button type="button" onClick={handleReset} disabled={saving} className="link">
              reset to defaults
            </button>
            {saved && <span className="fhelp">Saved</span>}
          </div>
        </div>
      )}
    </div>
  );
};

// Per-model editor for the TTS voice list the agent picks from with tts_create: id (base timbre),
// description (the vibe), gender. Seeded from a family registry; reset lets the backfill re-seed.
type VoiceDraft = { id: string; description: string; gender: 'male' | 'female' | 'neutral' };

export const VoiceCatalogEditor = ({ model, onSaved }: { model: Model; onSaved: () => void }) => {
  const toast = useToast();
  const catalog = model.voiceCatalog;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<VoiceDraft[]>(
    catalog ? catalog.map((v) => ({ id: v.id, description: v.description, gender: v.gender })) : [],
  );
  const catalogKey = JSON.stringify(catalog ?? null);
  useEffect(() => {
    setDraft(catalog ? catalog.map((v) => ({ id: v.id, description: v.description, gender: v.gender })) : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogKey]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  if (!catalog) {
    return (
      <p className="fhelp">Voices are not ready yet. Restart the Dojo, then edit them here.</p>
    );
  }

  const setVoice = (i: number, key: keyof VoiceDraft, value: string) => {
    setDraft((prev) => prev.map((v, idx) => (idx === i ? { ...v, [key]: value } : v)));
  };
  const addVoice = () => setDraft((prev) => [...prev, { id: '', description: '', gender: 'neutral' }]);
  const removeVoice = (i: number) => setDraft((prev) => prev.filter((_, idx) => idx !== i));

  const handleSave = async () => {
    const next: VoiceOption[] = draft
      .map((v) => ({ id: v.id.trim(), description: v.description.trim(), gender: v.gender }))
      .filter((v) => v.id.length > 0);
    setSaving(true);
    const result = await api.updateModelVoiceCatalog(model.id, next);
    setSaving(false);
    if (result.ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
      onSaved();
    } else {
      toast.error(result.error ?? 'The voices could not be saved.');
    }
  };

  const handleReset = async () => {
    if (!confirm('Reset to the default voices? Your edits will be cleared.')) return;
    setSaving(true);
    const result = await api.updateModelVoiceCatalog(model.id, null);
    setSaving(false);
    if (result.ok) {
      onSaved();
    } else {
      toast.error(result.error ?? 'The voices could not be reset.');
    }
  };

  return (
    <div className="mt-3 border-t border-ui/[0.08] pt-2.5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="text-[11px] text-ui/55 hover:text-ui/80 transition-colors flex items-center gap-1"
        title="The voices your agent can choose from."
      >
        <span>{open ? '▾' : '▸'}</span>
        Voices ({draft.length})
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          <div className="grid grid-cols-[96px_1fr_84px_28px] gap-1.5 text-[9px] uppercase tracking-wide text-ui/30 px-0.5">
            <span>Voice id</span>
            <span>Character</span>
            <span>Gender</span>
            <span></span>
          </div>
          {draft.map((v, i) => (
            <div key={i} className="grid grid-cols-[96px_1fr_84px_28px] gap-1.5 items-center">
              <input
                type="text"
                aria-label="Voice id"
                value={v.id}
                onChange={(e) => setVoice(i, 'id', e.target.value)}
                placeholder="onyx"
                className="glass-input text-[11px] font-mono"
              />
              <input
                type="text"
                aria-label="Character"
                value={v.description}
                onChange={(e) => setVoice(i, 'description', e.target.value)}
                placeholder="deep and authoritative"
                className="glass-input text-[11px]"
              />
              <select
                value={v.gender}
                onChange={(e) => setVoice(i, 'gender', e.target.value)}
                className="glass-input text-[11px]"
              >
                <option value="male">male</option>
                <option value="female">female</option>
                <option value="neutral">neutral</option>
              </select>
              <button
                type="button"
                onClick={() => removeVoice(i)}
                className="btn btn--sm btn--danger"
                title="Remove this voice"
                aria-label="Remove this voice"
              >
                ×
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={addVoice}
            className="link"
          >
            + add voice
          </button>
          <div className="srow flex-wrap pt-1">
            <button type="button" onClick={handleSave} disabled={saving} className="btn btn--sm">
              {saving ? 'Saving...' : 'Save'}
            </button>
            <button type="button" onClick={handleReset} disabled={saving} className="link">
              reset to defaults
            </button>
            {saved && <span className="fhelp">Saved</span>}
          </div>
        </div>
      )}
    </div>
  );
};
