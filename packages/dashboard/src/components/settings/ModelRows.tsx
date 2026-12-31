// ── Settings → The shared model-row stack: the rows, their editors, the badges and the Ollama host/RAM row.
// Providers and Models tabs would import each other for these, a cycle; both depend on this instead.

import { useEffect, useState, type ReactNode } from 'react';
import type { Provider, Model, GenerationParamSpec, VoiceOption } from '@dojo/shared';
import * as api from '../../lib/api';
import { useToast } from '../../hooks/useToast';
import { numInput } from '../../lib/provider-edits';
import { UnsetWindowNote, contextInputId } from './UnsetWindowNote';
import { Button, Check, Choice, Field, FoldCard, Icon, Note, Question, Row, Select, Switch, SwitchRow, Saved } from '../ui';


export const ProviderModelGroup = ({
  provider,
  models,
  primaryModelId,
  onToggle,
  onPricingChange,
  browseSection,
  question,
}: {
  provider: Provider;
  models: Model[];
  primaryModelId: string | null;
  onToggle: (model: Model) => void;
  onPricingChange: () => void;
  browseSection?: ReactNode;
  /** A question standing under one of the model rows. */
  question?: { id: string; node: ReactNode };
}) => {
  const enabledCount = models.filter(m => m.isEnabled).length;

  return (
    <FoldCard name={provider.name} closed={<p className="t-desc">{enabledCount}/{models.length} on</p>}>
      {provider.type === 'ollama' && <OllamaHostRamRow provider={provider} onChange={onPricingChange} />}
      <div className="divide-y divide-hair">
        {models.map(model => (
          <ModelRow
            key={model.id}
            model={model}
            providerType={provider.type}
            isPrimaryModel={model.id === primaryModelId}
            onToggle={() => onToggle(model)}
            onPricingChange={onPricingChange}
            question={question?.id === model.id ? question.node : undefined}
          />
        ))}
      </div>
      {browseSection}
    </FoldCard>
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

/** What a field shows. It follows the saved value when that changes, so an old one is never sent back. */
const useSaved = <T,>(saved: T) => {
  const field = useState(saved);
  const set = field[1];
  useEffect(() => set(saved), [saved, set]);
  return field;
};

// Ollama-only row for the host's RAM, which the num_ctx auto-sizer needs: localhost is
// auto-detected from the dojo host; for remote hosts the user types it and the server re-sizes.
const OllamaHostRamRow = ({ provider, onChange }: { provider: Provider; onChange: () => void }) => {
  const isLocal = isLocalOllamaBaseUrlClient(provider.baseUrl);
  const [ramInput, setRamInput] = useSaved(numInput(provider.hostRamGb));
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
    return <p className="t-desc mt-1.5">Memory: read from this Mac.</p>;
  }

  return (
    <Row
      name="Memory (GB)"
      help={!saved && !error && provider.hostRamGb === null ? 'Set it to get a suggested context size.' : undefined}
      control={<>
        {saved && <Saved />}
        <input
          type="number" step="1" min="1" max="2048" placeholder="GB" aria-label="Memory of that machine in GB"
          data-unsaved={ramInput !== String(provider.hostRamGb ?? '')}
          value={ramInput}
          onChange={(e) => setRamInput(e.target.value)}
          onBlur={handleSave}
          disabled={saving}
          className="disabled:opacity-60"
        />
      </>}
    >
      {error && <Note kind="error">{error}</Note>}
    </Row>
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

export const ModelRow = ({
  model,
  providerType,
  isPrimaryModel,
  onToggle,
  onPricingChange,
  question,
}: {
  model: Model;
  providerType: string;
  isPrimaryModel: boolean;
  onToggle: () => void;
  onPricingChange: () => void;
  question?: ReactNode;
}) => {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [askDelete, setAskDelete] = useState(false);
  // Set by a note under the row: the row opens if it is shut, and the named field is scrolled to and focused.
  const [goTo, setGoTo] = useState<string | null>(null);
  useEffect(() => {
    if (!goTo) return;
    const field = document.getElementById(goTo);
    field?.scrollIntoView?.({ block: 'center' });
    field?.focus();
    setGoTo(null);
  }, [goTo]);
  const show = (fieldId: string) => { setOpen(true); setGoTo(fieldId); };
  const priceId = `model-price-${model.id}`;
  // A blank box is an unknown price; 0 is free.
  const [inputCost, setInputCost] = useSaved(numInput(model.inputCostPerM ?? null));
  const [outputCost, setOutputCost] = useSaved(numInput(model.outputCostPerM ?? null));
  const currentSavedUnitValue = model.costPerUnit ?? model.costPerMegapixel ?? null;
  const [unitCost, setUnitCost] = useSaved(numInput(currentSavedUnitValue));
  const [pricingUnit, setPricingUnit] = useSaved<PricingUnit>(model.pricingUnit ?? 'token');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const supportsVideoGen = model.capabilities.includes('video_generation');
  const supportsAudioGen = model.capabilities.includes('audio_generation');
  const availableUnits = priceUnitsFor(new Set(model.capabilities));
  const showUnitToggle = availableUnits.length > 1;

  // Local optimistic state for the thinking toggle. Mirrors the prop but
  // flips instantly on click while the PATCH is in flight.
  const [thinkingEnabled, setThinkingEnabled] = useSaved(model.thinkingEnabled);
  const supportsThinking = model.capabilities.includes('thinking');
  // The level selector beside the toggle: shown only when the server says this model's wire
  // takes levels; `thinkingLevels` comes from the model contract, none means no selector.
  const thinkingLevels = model.thinkingLevels ?? [];
  const [thinkingLevel, setThinkingLevel] = useSaved<string>(model.thinkingLevel ?? 'high');

  // The user overwrites probed abilities directly, for when a provider doesn't advertise a new
  // model's true output (e.g. audio_generation). Each tap is saved.
  const [caps, setCaps] = useState(model.capabilities);
  const savedCaps = model.capabilities.join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setCaps(model.capabilities), [savedCaps]);
  const toggleCap = async (key: string) => {
    const next = caps.includes(key) ? caps.filter((c) => c !== key) : [...caps, key];
    setCaps(next);
    const result = await api.updateModelCapabilities(model.id, next);
    if (result.ok) onPricingChange(); // reload so the row and the pickers downstream refresh
    else {
      setCaps(model.capabilities);
      toast.error(result.error ?? 'The abilities could not be saved.');
    }
  };

  // Ollama-only per-model num_ctx: the box shows `override ?? recommended`; typing sets an
  // override, the reset button restores the RAM-aware recommendation.
  const isOllama = providerType === 'ollama';
  const effectiveNumCtx =
    model.numCtxOverride ?? model.numCtxRecommended ?? null;
  const [numCtxInput, setNumCtxInput] = useSaved(numInput(effectiveNumCtx));
  const [ctxSaving, setCtxSaving] = useState(false);
  const [ctxSaved, setCtxSaved] = useState(false);
  const [ctxError, setCtxError] = useState<string | null>(null);

  // Empty string → null (unknown).
  const typedPrice = (raw: string) => (raw.trim() === '' ? null : Number(raw));
  const parsedUnit = typedPrice(unitCost);
  const typedInput = typedPrice(inputCost);
  const typedOutput = typedPrice(outputCost);
  const unitHasChanges = parsedUnit !== currentSavedUnitValue;
  const tokenHasChanges =
    (typedInput !== null && typedInput !== model.inputCostPerM) ||
    (typedOutput !== null && typedOutput !== model.outputCostPerM);
  const hasChanges =
    pricingUnit !== (model.pricingUnit ?? 'token') ||
    (pricingUnit === 'token' ? tokenHasChanges : unitHasChanges);

  const handleSave = async () => {
    setSaving(true);
    const payload: Parameters<typeof api.updateModelPricing>[1] = {
      pricingUnit,
    };
    if (pricingUnit === 'token') {
      if (typedInput !== null) payload.inputCostPerM = typedInput;
      if (typedOutput !== null) payload.outputCostPerM = typedOutput;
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

  // A token price cannot be taken back to unknown, so an emptied box shows the saved one again.
  const handlePriceBlur = () => {
    if (typedInput === null) setInputCost(String(model.inputCostPerM ?? ''));
    if (typedOutput === null) setOutputCost(String(model.outputCostPerM ?? ''));
    if (hasChanges) void handleSave();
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

  const handleDelete = async () => {
    setAskDelete(false);
    const result = await api.deleteModel(model.id);
    if (result.ok) {
      toast.success(`${model.name} deleted`);
      onPricingChange();
    } else {
      toast.error(result.error ?? 'Delete failed');
    }
  };

  const abilities = [...CAPABILITIES, EMBEDDING].filter(c => model.capabilities.includes(c.key)).map(c => c.label);
  const facts = [
    isPrimaryModel && "Main agent's model",
    model.apiModelId,
    model.contextWindow && `${Math.round(model.contextWindow / 1000)}k context`,
    abilities.join(', ') || 'Abilities unknown',
  ].filter(Boolean).join(' · ');

  return (
    <div className="break-words" data-unsaved={hasChanges || numCtxInput !== numInput(effectiveNumCtx)}>
      <Row keep
        name={model.name}
        help={facts}
        open={open}
        onToggle={() => setOpen(!open)}
        control={model.protected ? undefined : <Switch label={`Use ${model.name}`} on={model.isEnabled} onChange={onToggle} />}
      >
      {open && question}
      <Choice label="What it can do" value={caps} options={CAPABILITIES.map((c) => ({ v: c.key, l: c.label, tip: c.title }))} onChange={toggleCap} />
      {supportsThinking && (
        <div data-tip="Off asks the model to answer without thinking first. Works with Ollama, OpenRouter and DeepSeek models.">
          <SwitchRow name="Enable thinking" on={thinkingEnabled} onChange={handleThinkingToggle} />
        </div>
      )}
      {supportsThinking && thinkingLevels.length > 0 && (
        <div data-tip="Low is quicker and cheaper. Max thinks longest.">
          <Row name="Thinking level" control={(
            <Select className="max-w-[140px]" aria-label="Thinking level" value={thinkingLevel} disabled={!thinkingEnabled} onChange={(e) => handleThinkingLevel(e.target.value)}>
              {thinkingLevels.map((lv) => (
                <option key={lv} value={lv}>{lv.charAt(0).toUpperCase() + lv.slice(1)}</option>
              ))}
            </Select>
          )} />
        </div>
      )}

      {showUnitToggle && (
        <div className="flex items-center gap-2 mb-2 flex-wrap">
          <span className="t-field">Priced by</span>
          <Choice label="Priced by" value={pricingUnit} options={availableUnits.map((u) => ({ v: u, l: PRICE_UNITS[u].label }))} onChange={handleUnitToggle} />
        </div>
      )}
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
      <div className="flex items-end gap-4 flex-wrap">
        {pricingUnit === 'token' ? (
          <>
            <Field label="Input $/M">
              <input
                id={priceId}
                type="number"
                step="0.01"
                min="0"
                aria-label="Input $/M"
                value={inputCost}
                onChange={(e) => setInputCost(e.target.value)}
                onBlur={handlePriceBlur}
                placeholder="unknown"
              />
            </Field>
            <Field label="Output $/M">
              <input
                type="number"
                step="0.01"
                min="0"
                aria-label="Output $/M"
                value={outputCost}
                onChange={(e) => setOutputCost(e.target.value)}
                onBlur={handlePriceBlur}
                placeholder="unknown"
              />
            </Field>
          </>
        ) : (
          <Field label={<span data-tip={PRICE_UNITS[pricingUnit].hint}>{PRICE_UNITS[pricingUnit].inputLabel}</span>}>
            <input
              id={priceId}
              type="number"
              step="0.001"
              min="0"
              aria-label={PRICE_UNITS[pricingUnit].inputLabel}
              value={unitCost}
              onChange={(e) => setUnitCost(e.target.value)}
              onBlur={() => hasChanges && handleSave()}
              placeholder="unknown"
            />
          </Field>
        )}
        {hasChanges && (
          <Button small busy={saving} onClick={handleSave}>Save</Button>
        )}
        {saved && <Saved />}
      </div>

      {isOllama && (
        <div>
          <div className="flex items-end gap-2 flex-wrap">
            <Field label="Context">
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
                className="disabled:opacity-60"
              />
            </Field>
            {model.numCtxRecommended !== null && (
              <button
                type="button"
                onClick={handleNumCtxReset}
                disabled={ctxSaving || (model.numCtxOverride === null && numCtxInput === String(model.numCtxRecommended))}
                className="link disabled:opacity-40"
                data-tip={`Use the suggested ${model.numCtxRecommended.toLocaleString()} tokens`}
              >
                reset
              </button>
            )}
            {ctxSaved && <Saved />}
          </div>
          {ctxError && <Note kind="error">{ctxError}</Note>}
          <p className="t-desc mt-1.5">
            {model.numCtxOverride !== null
              ? 'Set by you.'
              : model.numCtxRecommended !== null
              ? `Suggested for your memory (about ${Math.round(model.numCtxRecommended / 1024)}k).`
              : 'Higher uses more memory.'}
          </p>
        </div>
      )}

      <ModelLimitsEditor model={model} onSaved={onPricingChange} showContext={!isOllama} />
      </div>

      {supportsVideoGen && (
        <GenerationParamsEditor model={model} onSaved={onPricingChange} />
      )}

      {supportsAudioGen && (
        <VoiceCatalogEditor model={model} onSaved={onPricingChange} />
      )}
      {!model.protected && (askDelete
        ? <Question ask={`Delete "${model.name}"? It is removed from the Dojo.`} yes="Delete" onYes={handleDelete} onCancel={() => setAskDelete(false)} />
        : <Button kind="danger" small onClick={() => setAskDelete(true)}>Delete model</Button>)}
      </Row>
      <UnsetWindowNote model={model} onSet={() => show(contextInputId(model.id))} />
      {/* No rate on file (not an explicit 0): usage counts as $0, so a paid model with a failed lookup stays visible. */}
      {model.priceUnknown && (
        <Note kind="warn" className="pb-2">
          Price unknown. <button type="button" className="link" onClick={() => show(priceId)}>Set one</button>; until then it counts as $0 and not toward your budget.
        </Note>
      )}
      {!open && question}
    </div>
  );
};

// Corrects our guessed max-output and context for manual providers; blank means let discovery decide.
// A guessed window small enough collapses the output budget, and a thinking model then answers empty.
const ModelLimitsEditor = ({ model, onSaved, showContext }: { model: Model; onSaved: () => void; showContext: boolean }) => {
  const [maxOut, setMaxOut] = useSaved(numInput(model.maxOutputTokens ?? null));
  const [ctx, setCtx] = useSaved(numInput(model.contextWindow ?? null));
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
    <div data-unsaved={maxOut !== String(model.maxOutputTokens ?? '') || (showContext && ctx !== String(model.contextWindow ?? ''))}>
      <div className="flex items-end gap-4 flex-wrap">
        <Field label="Max reply">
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
            className="disabled:opacity-60"
          />
        </Field>
        {showContext && <Field label={<span data-tip="How much it can read at once. Match your server's setting.">Context</span>}>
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
            className="disabled:opacity-60"
          />
        </Field>}
        {saved && <Saved />}
      </div>
      {error && <Note kind="error">{error}</Note>}
      <p className="t-desc mt-1.5">In tokens. Blank is automatic.</p>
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
  const [askReset, setAskReset] = useState(false);

  if (!spec) {
    return (
      <p className="t-desc mt-1.5">Video settings are not ready yet. Restart the Dojo, then edit them here.</p>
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
    setAskReset(false);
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
    <div data-unsaved={JSON.stringify(draft) !== JSON.stringify(specToDraft(spec))}>
      <Button kind="word" small tip="The choices an agent has when it makes a video." onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        Generation parameters <Icon name={open ? 'down' : 'right'} small />
      </Button>
      {open && (
        <div className="mt-2 space-y-2 overflow-x-auto">
          <div className="grid grid-cols-[80px_1fr_52px_52px_64px_84px_70px] gap-1.5 t-label text-ink-3 px-0.5">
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
                <div className="min-w-0 break-all" data-tip="Untick to leave this out of the request to the model.">
                  <Check label={name} checked={d.accepted} onChange={(on) => setField(name, 'accepted', on)} />
                </div>
                <input
                  type="text"
                  aria-label={`${name} values`}
                  value={d.values}
                  onChange={(e) => setField(name, 'values', e.target.value)}
                  placeholder="comma-separated; blank uses min and max"
                  className="t-desc"
                />
                <input
                  type="text"
                  aria-label={`${name} min`}
                  value={d.min}
                  onChange={(e) => setField(name, 'min', e.target.value)}
                  className="t-desc text-right"
                />
                <input
                  type="text"
                  aria-label={`${name} max`}
                  value={d.max}
                  onChange={(e) => setField(name, 'max', e.target.value)}
                  className="t-desc text-right"
                />
                <input
                  type="text"
                  aria-label={`${name} default`}
                  value={d.default}
                  onChange={(e) => setField(name, 'default', e.target.value)}
                  className="t-desc text-right"
                />
                <input
                  type="text"
                  aria-label={`${name} wireField`}
                  value={d.wireField}
                  onChange={(e) => setField(name, 'wireField', e.target.value)}
                  className="t-desc"
                />
                <Select value={d.wireType} onChange={(e) => setField(name, 'wireType', e.target.value as 'string' | 'number')}>
                  <option value="string">string</option>
                  <option value="number">number</option>
                </Select>
              </div>
            );
          })}
          <div className="flex items-center gap-2 flex-wrap pt-1">
            <Button small busy={saving} onClick={handleSave}>Save</Button>
            <Button kind="word" small onClick={() => setAskReset(true)} disabled={saving}>Reset to defaults</Button>
            {saved && <Saved />}
          </div>
          {askReset && <Question ask="Reset to the defaults? Your edits will be cleared." yes="Reset" onYes={handleReset} onCancel={() => setAskReset(false)} />}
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
  const [askReset, setAskReset] = useState(false);

  if (!catalog) {
    return (
      <p className="t-desc mt-1.5">Voices are not ready yet. Restart the Dojo, then edit them here.</p>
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
    setAskReset(false);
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
    <div data-unsaved={draft.length !== catalog.length || draft.some((v, i) => v.id !== catalog[i].id || v.description !== catalog[i].description || v.gender !== catalog[i].gender)}>
      <Button kind="word" small tip="The voices your agent can choose from." onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        Voices ({draft.length}) <Icon name={open ? 'down' : 'right'} small />
      </Button>
      {open && (
        <div className="mt-2 space-y-2">
          <div className="grid grid-cols-[96px_1fr_84px_28px] gap-1.5 t-label text-ink-3 px-0.5">
            <span>Voice id</span>
            <span>Character</span>
            <span>Gender</span>
          </div>
          {draft.map((v, i) => (
            <div key={i} className="grid grid-cols-[96px_1fr_84px_28px] gap-1.5 items-center">
              <input
                type="text"
                aria-label="Voice id"
                value={v.id}
                onChange={(e) => setVoice(i, 'id', e.target.value)}
                placeholder="onyx"
                className="t-desc"
              />
              <input
                type="text"
                aria-label="Character"
                value={v.description}
                onChange={(e) => setVoice(i, 'description', e.target.value)}
                placeholder="deep and authoritative"
                className="t-desc"
              />
              <Select value={v.gender} onChange={(e) => setVoice(i, 'gender', e.target.value)}>
                <option value="male">male</option>
                <option value="female">female</option>
                <option value="neutral">neutral</option>
              </Select>
              <Button kind="icon" small tip="Remove this voice" onClick={() => removeVoice(i)}><Icon name="x" small /></Button>
            </div>
          ))}
          <Button small onClick={addVoice}><Icon name="plus" small /> Add voice</Button>
          <div className="flex items-center gap-2 flex-wrap pt-1">
            <Button small busy={saving} onClick={handleSave}>Save</Button>
            <Button kind="word" small onClick={() => setAskReset(true)} disabled={saving}>Reset to defaults</Button>
            {saved && <Saved />}
          </div>
          {askReset && <Question ask="Reset to the default voices? Your edits will be cleared." yes="Reset" onYes={handleReset} onCancel={() => setAskReset(false)} />}
        </div>
      )}
    </div>
  );
};
