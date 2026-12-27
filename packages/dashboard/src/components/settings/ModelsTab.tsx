// ── Settings → The Models tab: the browse/add flows and the per-provider model list.

import { useState, useEffect, useRef } from 'react';
import type { Provider, Model } from '@dojo/shared';
import * as api from '../../lib/api';
import { useToast } from '../../hooks/useToast';
import { parseUtc } from '../../lib/dates';
import { formatCost } from '../../lib/model-cost';
import { isEnterNotComposing } from '../../lib/enter-key';
import { ProviderModelGroup, CAPABILITIES, PRICE_UNITS, priceUnitsFor, type PricingUnit } from './ModelRows';
import {
  FallbackVisionModelCard, ImageGenModelCard, VideoGenModelCard, AudioGenModelCard,
  MusicGenModelCard, TranscriptionModelCard,
} from './CapabilityModelCards';
import { AgentModelOption } from '../AgentModelOption';
import { isListedAgentModel } from '../../lib/role-models';
import { Button, Cards, Choice, Dialog, Field, LoadFailed, Loading, Note, Question, Select, Icon } from '../ui';


/** A search of one provider's catalog: only the newest search's answer is shown. */
export const useModelSearch = (providerId: string) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<api.BrowseModelResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [noMatch, setNoMatch] = useState<string | null>(null);   // the words the last search found nothing for
  const [searchError, setSearchError] = useState<string | null>(null);
  const latestSearch = useRef(0);
  const inFlightQuery = useRef('');

  const handleSearch = async () => {
    const words = query.trim();
    // Same words already on their way: ignore Enter. Different words: the newer search takes over.
    if (!words || (searching && inFlightQuery.current === words)) return;
    inFlightQuery.current = words;
    const mine = ++latestSearch.current;
    setSearching(true);
    setNoMatch(null);
    setSearchError(null);
    try {
      const result = await api.browseProviderModels(providerId, words);
      if (mine !== latestSearch.current) return;
      if (result.ok) { setResults(result.data); if (result.data.length === 0) setNoMatch(words); }
      else setSearchError(result.error ?? 'The search did not work.');
    } finally {
      if (mine === latestSearch.current) setSearching(false);
    }
  };

  /** A model that was added leaves the list. */
  const dropResult = (apiModelId: string) => setResults((prev) => prev.filter((r) => r.apiModelId !== apiModelId));

  return { query, setQuery, results, dropResult, searching, noMatch, searchError, handleSearch };
};

export const BrowseModels = ({ providerId, providerName, onModelAdded }: { providerId: string; providerName: string; onModelAdded: () => void }) => {
  const { query, setQuery, results, dropResult, searching, noMatch, searchError, handleSearch } = useModelSearch(providerId);
  // The model the user clicked "Add" on; drives the pricing modal. Adding
  // is confirmed from inside the modal so the user can pull/enter a price.
  const [pricingModalModel, setPricingModalModel] = useState<api.BrowseModelResult | null>(null);

  const handleAdded = (apiModelId: string) => {
    dropResult(apiModelId);
    setPricingModalModel(null);
    onModelAdded();
  };

  return (
    <div className="space-y-3 border-t border-hair pt-3">
      <h3 className="t-field">Browse {providerName} models</h3>
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => isEnterNotComposing(e) && handleSearch()}
          placeholder="Search models, e.g. llama"
          aria-label="Search models"
          className="flex-1 min-w-0"
        />
        <Button small busy={searching} onClick={handleSearch} disabled={searching || !query.trim()} className="shrink-0">Search</Button>
      </div>

      {searchError && <Note kind="error">{searchError}</Note>}

      {results.length > 0 && (
        <div className="divide-y divide-hair max-h-[400px] overflow-y-auto">
          {results.map((model) => (
            <div key={model.apiModelId} className="flex items-center justify-between gap-2 py-2">
              <div className="min-w-0 flex-1 break-words">
                <div className="t-body text-ink">{model.name}</div>
                <div className="t-desc mt-1.5 flex flex-wrap items-center gap-x-2">
                  <span className="break-all">{model.apiModelId}</span>
                  {model.contextWindow && <span>{(model.contextWindow / 1000).toFixed(0)}k context</span>}
                  {model.maxOutputTokens && <span>{(model.maxOutputTokens / 1000).toFixed(0)}k reply</span>}
                  {model.priceAvailable === false ? (
                    <span>No price listed</span>
                  ) : (
                    <>
                      <span>In: {formatCost(model.inputCostPerM)}/M</span>
                      <span>Out: {formatCost(model.outputCostPerM)}/M</span>
                    </>
                  )}
                </div>
              </div>
              <Button small onClick={() => setPricingModalModel(model)} className="shrink-0">
                Add
              </Button>
            </div>
          ))}
        </div>
      )}

      {noMatch && <p className="t-desc mt-1.5">No models match "{noMatch}".</p>}

      {pricingModalModel && (
        <AddModelPricingModal
          providerId={providerId}
          model={pricingModalModel}
          onClose={() => setPricingModalModel(null)}
          onAdded={() => handleAdded(pricingModalModel.apiModelId)}
        />
      )}

      <ManualAddModel providerId={providerId} onModelAdded={onModelAdded} />
    </div>
  );
};

// Empty means unknown, "0" means free: two different saved states.
const parsePrice = (s: string): number | null => {
  const trimmed = s.trim();
  if (trimmed === '') return null;
  const n = parseFloat(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

// Add-from-catalog pricing modal: pre-fills a catalog price, says so in red when the
// provider lists none; every unit is offered so per-song / per-clip models price correctly.

const AddModelPricingModal = ({
  providerId,
  model,
  onClose,
  onAdded,
}: {
  providerId: string;
  model: api.BrowseModelResult;
  onClose: () => void;
  onAdded: () => void;
}) => {
  const priceAvailable = model.priceAvailable !== false;

  // Default unit: token when the catalog gave a price, else guessed from the output
  // modality (video → second, image → megapixel, audio → item) so generators land right.
  const guessUnit = (): PricingUnit => {
    if (priceAvailable) return 'token';
    const mods = model.outputModalities ?? [];
    if (mods.includes('video')) return 'second';
    if (mods.includes('audio')) return 'item';
    if (mods.includes('image')) return 'megapixel';
    return 'token';
  };

  const [unit, setUnit] = useState<PricingUnit>(guessUnit());
  const [inputPrice, setInputPrice] = useState(
    model.inputCostPerM !== null && model.inputCostPerM !== undefined ? String(model.inputCostPerM) : '',
  );
  const [outputPrice, setOutputPrice] = useState(
    model.outputCostPerM !== null && model.outputCostPerM !== undefined ? String(model.outputCostPerM) : '',
  );
  const [unitPrice, setUnitPrice] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirm = async () => {
    setAdding(true);
    setError(null);
    const result = await api.addProviderModel(providerId, {
      ...model,
      pricingUnit: unit,
      inputCostPerM: unit === 'token' ? parsePrice(inputPrice) : null,
      outputCostPerM: unit === 'token' ? parsePrice(outputPrice) : null,
      costPerUnit: unit === 'token' ? null : parsePrice(unitPrice),
      // A token price that differs from the catalog pre-fill was typed by the owner.
      priceSetByOwner: unit === 'token' && (parsePrice(inputPrice) !== (model.inputCostPerM ?? null)
        || parsePrice(outputPrice) !== (model.outputCostPerM ?? null)),
    } as api.BrowseModelResult & { priceSetByOwner?: boolean });
    setAdding(false);
    if (result.ok) onAdded();
    else setError(result.error ?? 'The model could not be added.');
  };

  return (
    <Dialog title="Add model" size="wide" locked={adding} onClose={onClose}>
      <p className="t-desc mt-1.5 break-words">{model.name}</p>
      <p className="t-desc mt-1.5 break-all">{model.apiModelId}</p>

      {priceAvailable ? (
        <p className="t-desc mt-3">Price from the provider. Change it if needed.</p>
      ) : (
        <Note kind="warn" className="mt-3">No price listed. Enter one, or leave blank to set it later.</Note>
      )}

      <div className="mt-4">
        <label className="t-field block mb-1.5">Priced by</label>
        <Choice label="Priced by" value={unit} options={(Object.keys(PRICE_UNITS) as PricingUnit[]).map((u) => ({ v: u, l: PRICE_UNITS[u].label }))} onChange={setUnit} />
        <p className="t-desc mt-1.5">{PRICE_UNITS[unit].hint}</p>
      </div>

      <div className="mt-4">
        {unit === 'token' ? (
          <div className="flex gap-2">
            <Field label="Input $/M" className="flex-1">
              <input
                type="number" min="0" step="any" value={inputPrice}
                onChange={(e) => setInputPrice(e.target.value)}
                placeholder="unknown"
              />
            </Field>
            <Field label="Output $/M" className="flex-1">
              <input
                type="number" min="0" step="any" value={outputPrice}
                onChange={(e) => setOutputPrice(e.target.value)}
                placeholder="unknown"
              />
            </Field>
          </div>
        ) : (
          <Field label={PRICE_UNITS[unit].inputLabel}>
            <input
              type="number" min="0" step="any" value={unitPrice}
              onChange={(e) => setUnitPrice(e.target.value)}
              placeholder="unknown"
            />
          </Field>
        )}
      </div>

      {error && <Note kind="error" className="mt-3">{error}</Note>}

      <div className="mt-5 flex justify-end gap-2">
        <Button small onClick={onClose} disabled={adding}>
          Cancel
        </Button>
        <Button kind="main" small busy={adding} onClick={handleConfirm}>Add model</Button>
      </div>
    </Dialog>
  );
};

const ManualAddModel = ({ providerId, onModelAdded }: { providerId: string; onModelAdded: () => void }) => {
  const [expanded, setExpanded] = useState(false);
  const [modelId, setModelId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [selectedCaps, setSelectedCaps] = useState<Set<string>>(new Set());
  const [pricingUnit, setPricingUnit] = useState<PricingUnit>('token');
  const [inputPrice, setInputPrice] = useState('');
  const [outputPrice, setOutputPrice] = useState('');
  const [unitPrice, setUnitPrice] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const availableUnits = priceUnitsFor(selectedCaps);

  // If the user untoggled a capability that the current unit depended
  // on, snap back to token so we don't submit an invalid combo.
  useEffect(() => {
    if (!availableUnits.includes(pricingUnit)) setPricingUnit('token');
  }, [availableUnits, pricingUnit]);

  const toggleCap = (key: string) => {
    setSelectedCaps(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleAdd = async () => {
    const trimmedId = modelId.trim();
    if (!trimmedId) { setError('Enter a model ID'); return; }
    setError(null);
    setAdding(true);

    // The chosen unit can go stale between toggles; snap to token rather than submit an invalid combo.
    const effectiveUnit: PricingUnit =
      availableUnits.includes(pricingUnit) ? pricingUnit : 'token';

    const result = await api.addProviderModel(providerId, {
      apiModelId: trimmedId,
      name: displayName.trim() || trimmedId,
      contextWindow: null,
      maxOutputTokens: null,
      inputCostPerM: effectiveUnit === 'token' ? parsePrice(inputPrice) : null,
      outputCostPerM: effectiveUnit === 'token' ? parsePrice(outputPrice) : null,
      pricingUnit: effectiveUnit,
      costPerUnit: effectiveUnit === 'token' ? null : parsePrice(unitPrice),
      capabilities: Array.from(selectedCaps),
      // A typed token price (even "0" = free) is the owner's own.
      priceSetByOwner: effectiveUnit === 'token' && (parsePrice(inputPrice) !== null || parsePrice(outputPrice) !== null),
    } as api.BrowseModelResult & { capabilities?: string[]; pricingUnit?: PricingUnit; costPerUnit?: number | null; priceSetByOwner?: boolean });

    setAdding(false);
    if (result.ok) {
      setModelId('');
      setDisplayName('');
      setSelectedCaps(new Set());
      setInputPrice('');
      setOutputPrice('');
      setUnitPrice('');
      setPricingUnit('token');
      setExpanded(false);
      onModelAdded();
    } else {
      setError(result.error ?? 'The model could not be added.');
    }
  };

  return (
    <div className="border-t border-hair pt-3 mt-3">
      <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded} className="link">
        Add a model by its ID <Icon name={expanded ? 'down' : 'right'} small />
      </button>

      {expanded && (
        <div className="mt-3 space-y-3">
          <p className="t-desc mt-1.5">For a model the search does not list.</p>

          <input
            type="text"
            value={modelId}
            onChange={(e) => setModelId(e.target.value)}
            placeholder="Model ID, exactly as the provider writes it"
            aria-label="Model ID"
          />

          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Name (optional)"
            aria-label="Name"
          />

          <div>
            <label className="t-field block mb-1.5">What it can do</label>
            <Choice label="What it can do" value={[...selectedCaps]} options={CAPABILITIES.map((c) => ({ v: c.key, l: c.label, tip: c.title }))} onChange={toggleCap} />
          </div>

          <div>
            <div className="flex items-center justify-between mb-2 gap-2 flex-wrap">
              <label className="t-field">Price (optional)</label>
              {availableUnits.length > 1 && (
                <Choice label="Priced by" value={pricingUnit} options={availableUnits.map((u) => ({ v: u, l: PRICE_UNITS[u].label }))} onChange={setPricingUnit} />
              )}
            </div>
            {pricingUnit === 'token' ? (
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number" step="0.01" min="0"
                  value={inputPrice}
                  onChange={(e) => setInputPrice(e.target.value)}
                  placeholder="Input $/M"
                  aria-label="Input $/M"
                />
                <input
                  type="number" step="0.01" min="0"
                  value={outputPrice}
                  onChange={(e) => setOutputPrice(e.target.value)}
                  placeholder="Output $/M"
                  aria-label="Output $/M"
                />
              </div>
            ) : (
              <input
                type="number" step="0.001" min="0"
                value={unitPrice}
                onChange={(e) => setUnitPrice(e.target.value)}
                placeholder={PRICE_UNITS[pricingUnit].inputLabel}
                aria-label={PRICE_UNITS[pricingUnit].inputLabel}
              />
            )}
            <p className="t-desc mt-1.5">{PRICE_UNITS[pricingUnit].hint}</p>
          </div>

          <Button small busy={adding} onClick={handleAdd} disabled={adding || !modelId.trim()}>Add model</Button>
          {error && <Note kind="error">{error}</Note>}
        </div>
      )}
    </div>
  );
};

export const ModelsTab = () => {
  const toast = useToast();
  const [models, setModels] = useState<Model[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [primaryModelId, setPrimaryModelId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [settingModel, setSettingModel] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [primaryAgentId, setPrimaryAgentId] = useState('primary');
  // True when the last read of which agent is primary, or of its model, failed.
  const [primaryFailed, setPrimaryFailed] = useState(false);
  // Turning off a model that is in use asks first, under its row.
  const [asking, setAsking] = useState<{ id: string; ask: string } | null>(null);

  const loadData = async () => {
    const pidResult = await api.getSetting('primary_agent_id');
    const pid = pidResult.ok && pidResult.data.value ? pidResult.data.value : 'primary';
    setPrimaryAgentId(pid);
    const [modelsResult, agentResult, providersResult] = await Promise.all([
      api.getModels(),
      api.getAgent(pid),
      api.getProviders(),
    ]);
    if (modelsResult.ok) setModels(modelsResult.data);
    if (agentResult.ok) setPrimaryModelId(agentResult.data.modelId);
    setPrimaryFailed(!pidResult.ok || !agentResult.ok);
    if (providersResult.ok) setProviders(providersResult.data);
    setLoadError(!providersResult.ok ? providersResult.error : !modelsResult.ok ? modelsResult.error : null);
    setLoading(false);
  };

  useEffect(() => {
    loadData();
  }, []);

  const turnOff = async (id: string) => {
    setAsking(null);
    const result = await api.disableModels([id]);
    if (result.ok) {
      if (result.data.agentsMoved > 0) toast.info(`${result.data.agentsMoved} agent(s) moved to another model.`);
      await loadData();   // the main agent may be one of them
    } else {
      toast.error(result.error ?? 'The change could not be saved.');
    }
  };

  const toggleModel = async (model: Model) => {
    if (model.isEnabled) {
      const usage = await api.checkModelUsage([model.id]);
      if (!usage.ok) {
        setAsking({ id: model.id, ask: `Could not check which agents use this model (${usage.error}). Turn it off anyway?` });
      } else if (usage.data.usages.length > 0) {
        const affected = usage.data.usages[0].usedBy.map(u => u.name).join(', ');
        setAsking({ id: model.id, ask: `Used by ${affected}. Turning it off moves them to another model of 64K or more. Continue?` });
      } else {
        await turnOff(model.id);
      }
    } else {
      const result = await api.enableModels([model.id]);
      if (result.ok) {
        setModels((prev) =>
          prev.map((m) => (m.id === model.id ? { ...m, isEnabled: true } : m)),
        );
      } else {
        toast.error(result.error ?? 'The change could not be saved.');
      }
    }
  };

  const handleSetPrimaryModel = async (modelId: string) => {
    setSettingModel(true);
    const result = await api.setAgentModel(primaryAgentId, modelId);
    if (result.ok) setPrimaryModelId(modelId); else toast.error(result.error ?? 'The model could not be set.');
    setSettingModel(false);
  };

  if (loading) return <Loading />;

  const enabledModels = models.filter((m) => m.isEnabled);
  const showWarning = !primaryFailed && !primaryModelId && enabledModels.length > 0;

  return (
    <div className="space-y-3 max-w-4xl">
      {primaryFailed && <Note kind="warn">Could not read the main agent&apos;s model right now.</Note>}
      {showWarning && (
        <Note kind="warn">
          <p>Your main agent can&apos;t respond to messages without a model.</p>
          <Select onChange={(e) => handleSetPrimaryModel(e.target.value)} disabled={settingModel} defaultValue="" aria-label="Model for your main agent">
            <option value="" disabled>
              Set model
            </option>
            {enabledModels.filter(isListedAgentModel).map((m) => <AgentModelOption key={m.id} model={m} label={m.name} />)}
          </Select>
          {settingModel && <Loading inline label="Setting the model..." />}
        </Note>
      )}

      {loadError !== null && <LoadFailed what="the providers and their models" error={loadError} onRetry={() => void loadData()} />}

      {providers.length === 0 ? (
        loadError === null && <p className="t-desc mt-1.5">No providers yet. Add one in the Providers tab.</p>
      ) : (
        providers.map(provider => {
          const providerModels = models
            .filter(m => m.providerId === provider.id)
            .sort((a, b) => (parseUtc(a.createdAt)?.getTime() ?? 0) - (parseUtc(b.createdAt)?.getTime() ?? 0));
          const isAggregator = provider.type === 'openai-compatible' && provider.isValidated;
          // Skip empty groups EXCEPT aggregators: they need the browse box visible
          if (providerModels.length === 0 && !isAggregator) return null;
          return (
            <ProviderModelGroup
              key={provider.id}
              provider={provider}
              models={providerModels}
              primaryModelId={primaryModelId}
              onToggle={toggleModel}
              onPricingChange={loadData}
              question={asking ? { id: asking.id, node: <Question ask={asking.ask} yes="Turn off" onYes={() => turnOff(asking.id)} onCancel={() => setAsking(null)} /> } : undefined}
              browseSection={isAggregator ? (
                <BrowseModels
                  providerId={provider.id}
                  providerName={provider.name}
                  onModelAdded={loadData}
                />
              ) : undefined}
            />
          );
        })
      )}

      {/* Platform-level model pickers, below the provider catalogs. They take the live models
          list as a prop, so newly added models show in the dropdowns without a page reload. */}
      <Cards className="pt-3">
        <FallbackVisionModelCard models={models} />
        <ImageGenModelCard models={models} />
        <VideoGenModelCard models={models} />
        <AudioGenModelCard models={models} />
        <MusicGenModelCard models={models} />
        <TranscriptionModelCard models={models} />
      </Cards>
    </div>
  );
};
