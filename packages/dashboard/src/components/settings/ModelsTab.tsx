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
import { ModalShell } from '../ModalShell';
import { AgentModelOption } from '../AgentModelOption';
import { isListedAgentModel } from '../../lib/role-models';


export const BrowseModels = ({ providerId, providerName, onModelAdded }: { providerId: string; providerName: string; onModelAdded: () => void }) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<api.BrowseModelResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  // The model the user clicked "Add" on; drives the pricing modal. Adding
  // is confirmed from inside the modal so the user can pull/enter a price.
  const [pricingModalModel, setPricingModalModel] = useState<api.BrowseModelResult | null>(null);
  const latestSearch = useRef(0);
  const inFlightQuery = useRef('');

  const handleSearch = async () => {
    // Same words already on their way: ignore Enter. Different words: the newer search takes over.
    if (!query.trim() || (searching && inFlightQuery.current === query.trim())) return;
    inFlightQuery.current = query.trim();
    const mine = ++latestSearch.current;
    setSearching(true);
    setSearched(true);
    setSearchError(null);
    try {
      const result = await api.browseProviderModels(providerId, query.trim());
      if (mine !== latestSearch.current) return;
      if (result.ok) setResults(result.data);
      else setSearchError(result.error ?? 'The search did not work.');
    } finally {
      if (mine === latestSearch.current) setSearching(false);
    }
  };

  const handleAdded = (apiModelId: string) => {
    setResults(prev => prev.filter(r => r.apiModelId !== apiModelId));
    setPricingModalModel(null);
    onModelAdded();
  };

  return (
    <div className="tile space-y-3">
      <h3 className="scard__title">Browse {providerName} models</h3>
      <div className="srow">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => isEnterNotComposing(e) && handleSearch()}
          placeholder="Search models, e.g. llama"
          aria-label="Search models"
          className="finput flex-1 min-w-0"
          style={{ width: 'auto' }}
        />
        <button
          type="button"
          onClick={handleSearch}
          disabled={searching || !query.trim()}
          className="btn btn--sm shrink-0"
        >
          {searching ? 'Searching...' : 'Search'}
        </button>
      </div>

      {searchError && <p className="note--bad break-words">{searchError}</p>}

      {results.length > 0 && (
        <div className="space-y-1.5 max-h-[400px] overflow-y-auto">
          {results.map((model) => (
            <div key={model.apiModelId} className="flex items-center justify-between gap-2 glass-nested p-2.5 rounded-lg">
              <div className="min-w-0 flex-1 break-words">
                <div className="text-sm text-ui/90">{model.name}</div>
                <div className="fhelp flex flex-wrap items-center gap-x-2">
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
              <button type="button" onClick={() => setPricingModalModel(model)} className="btn btn--sm shrink-0">
                Add
              </button>
            </div>
          ))}
        </div>
      )}

      {searched && results.length === 0 && !searching && !searchError && (
        <p className="fhelp">No models match "{query}".</p>
      )}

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

  const parsePrice = (s: string): number | null => {
    const trimmed = s.trim();
    if (trimmed === '') return null;
    const n = parseFloat(trimmed);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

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
    <>
      {/* The dim stays its own layer: the `.dojo3-stage` backdrop reset only ever
          makes the backdrop transparent, so folding it in would dim nothing. */}
      <div className="fixed inset-0 bg-black/50" />
      <ModalShell
        onClose={onClose}
        label="Add model"
        backdropClassName="fixed inset-0 z-50 flex items-center justify-center p-4"
        panelClassName="glass-modal-bg relative z-10 w-full max-w-md p-5 rounded-2xl shadow-xl"
        closeOnEscape={!adding}
        closeOnBackdrop={!adding}
      >
        <h3 className="scard__title">Add model</h3>
        <p className="fhelp break-words">{model.name}</p>
        <p className="fhelp break-all">{model.apiModelId}</p>

        {priceAvailable ? (
          <p className="fhelp mt-3">Price from the provider. Change it if needed.</p>
        ) : (
          <p className="note--warn mt-3">No price listed. Enter one, or leave blank to set it later.</p>
        )}

        <div className="mt-4">
          <label className="flabel">Priced by</label>
          <div className="tabs">
            {(Object.keys(PRICE_UNITS) as PricingUnit[]).map((u) => (
              <button
                key={u}
                type="button"
                aria-pressed={unit === u}
                onClick={() => setUnit(u)}
                className={`tab${unit === u ? ' is-active' : ''}`}
              >
                {PRICE_UNITS[u].label}
              </button>
            ))}
          </div>
          <p className="fhelp">{PRICE_UNITS[unit].hint}</p>
        </div>

        <div className="mt-4">
          {unit === 'token' ? (
            <div className="flex gap-2">
              <div className="flex-1">
                <label className="flabel">Input $/M</label>
                <input
                  type="number" min="0" step="any" value={inputPrice}
                  onChange={(e) => setInputPrice(e.target.value)}
                  placeholder="unknown"
                  className="finput"
                />
              </div>
              <div className="flex-1">
                <label className="flabel">Output $/M</label>
                <input
                  type="number" min="0" step="any" value={outputPrice}
                  onChange={(e) => setOutputPrice(e.target.value)}
                  placeholder="unknown"
                  className="finput"
                />
              </div>
            </div>
          ) : (
            <div>
              <label className="flabel">{PRICE_UNITS[unit].inputLabel}</label>
              <input
                type="number" min="0" step="any" value={unitPrice}
                onChange={(e) => setUnitPrice(e.target.value)}
                placeholder="unknown"
                className="finput"
              />
            </div>
          )}
        </div>

        {error && <p className="note--bad mt-3">{error}</p>}

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={adding} className="btn btn--sm">
            Cancel
          </button>
          <button type="button" onClick={handleConfirm} disabled={adding} className="btn btn--sm btn--primary">
            {adding ? 'Adding...' : 'Add model'}
          </button>
        </div>
      </ModalShell>
    </>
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

  // Empty means unknown, "0" means free: two different saved states.
  const parsePrice = (s: string): number | null => {
    const trimmed = s.trim();
    if (trimmed === '') return null;
    const n = parseFloat(trimmed);
    return Number.isFinite(n) && n >= 0 ? n : null;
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
    <div className="border-t border-ui/[0.06] pt-3 mt-3">
      <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded} className="link">
        {expanded ? '▾' : '▸'} Add a model by its ID
      </button>

      {expanded && (
        <div className="mt-3 space-y-3">
          <p className="fhelp">For a model the search does not list.</p>

          <input
            type="text"
            value={modelId}
            onChange={(e) => setModelId(e.target.value)}
            placeholder="Model ID, exactly as the provider writes it"
            aria-label="Model ID"
            className="finput"
          />

          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Name (optional)"
            aria-label="Name"
            className="finput"
          />

          <div>
            <label className="flabel">What it can do</label>
            <div className="flex flex-wrap gap-2">
              {CAPABILITIES.map(cap => (
                <button
                  key={cap.key}
                  type="button"
                  aria-pressed={selectedCaps.has(cap.key)}
                  onClick={() => toggleCap(cap.key)}
                  title={cap.title}
                  className={`btn btn--sm ${selectedCaps.has(cap.key) ? 'btn--primary' : ''}`}
                >
                  {cap.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-2 gap-2 flex-wrap">
              <label className="flabel" style={{ marginBottom: 0 }}>Price (optional)</label>
              {availableUnits.length > 1 && (
                <div className="tabs">
                  {availableUnits.map((unit) => (
                    <button
                      key={unit}
                      type="button"
                      aria-pressed={pricingUnit === unit}
                      onClick={() => setPricingUnit(unit)}
                      className={`tab${pricingUnit === unit ? ' is-active' : ''}`}
                    >
                      {PRICE_UNITS[unit].label}
                    </button>
                  ))}
                </div>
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
                  className="finput"
                />
                <input
                  type="number" step="0.01" min="0"
                  value={outputPrice}
                  onChange={(e) => setOutputPrice(e.target.value)}
                  placeholder="Output $/M"
                  aria-label="Output $/M"
                  className="finput"
                />
              </div>
            ) : (
              <input
                type="number" step="0.001" min="0"
                value={unitPrice}
                onChange={(e) => setUnitPrice(e.target.value)}
                placeholder={PRICE_UNITS[pricingUnit].inputLabel}
                aria-label={PRICE_UNITS[pricingUnit].inputLabel}
                className="finput"
              />
            )}
            <p className="fhelp">{PRICE_UNITS[pricingUnit].hint}</p>
          </div>

          <button type="button" onClick={handleAdd} disabled={adding || !modelId.trim()} className="btn btn--sm">
            {adding ? 'Adding...' : 'Add model'}
          </button>
          {error && <p className="note--bad">{error}</p>}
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

  const [primaryAgentId, setPrimaryAgentId] = useState('primary');
  // False until both look-ups (which agent is primary, and its model) have answered.
  const [primaryKnown, setPrimaryKnown] = useState(false);

  const loadData = async () => {
    setPrimaryKnown(false);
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
    setPrimaryKnown(pidResult.ok && agentResult.ok);
    if (providersResult.ok) setProviders(providersResult.data);
    setLoading(false);
  };

  useEffect(() => {
    loadData();
  }, []);

  const toggleModel = async (model: Model) => {
    if (model.isEnabled) {
      const usage = await api.checkModelUsage([model.id]);
      if (!usage.ok) {
        if (!window.confirm(`Could not check which agents use this model (${usage.error}). Turn it off anyway?`)) return;
      } else if (usage.data.usages.length > 0) {
        const affected = usage.data.usages[0].usedBy.map(u => u.name).join(', ');
        if (!window.confirm(`Used by ${affected}.\n\nTurning it off moves them to another model of 64K or more. Continue?`)) {
          return;
        }
      }
      const result = await api.disableModels([model.id]);
      if (result.ok) {
        setModels((prev) =>
          prev.map((m) => (m.id === model.id ? { ...m, isEnabled: false } : m)),
        );
        if (result.data.agentsMoved > 0) toast.info(`${result.data.agentsMoved} agent(s) moved to another model.`);
      } else {
        toast.error(result.error ?? 'The change could not be saved.');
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

  if (loading) return <div className="loading-state">Loading...</div>;

  const enabledModels = models.filter((m) => m.isEnabled);
  const showWarning = primaryKnown && !primaryModelId && enabledModels.length > 0;

  return (
    <div className="space-y-3 max-w-4xl">
      {!primaryKnown && <div className="note--warn">Could not read the main agent&apos;s model right now.</div>}
      {showWarning && (
        <div className="note--warn flex flex-wrap items-center justify-between gap-3">
          <p>Your main agent can&apos;t respond to messages without a model.</p>
          <select
            onChange={(e) => handleSetPrimaryModel(e.target.value)}
            disabled={settingModel}
            defaultValue=""
            aria-label="Model for your main agent"
            className="finput field--select"
          >
            <option value="" disabled>
              {settingModel ? 'Setting...' : 'Set model'}
            </option>
            {enabledModels.filter(isListedAgentModel).map((m) => <AgentModelOption key={m.id} model={m} label={m.name} />)}
          </select>
        </div>
      )}

      {providers.length === 0 ? (
        <p className="fhelp">No providers yet. Add one in the Providers tab.</p>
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
      <div className="scards pt-3">
        <FallbackVisionModelCard models={models} />
        <ImageGenModelCard models={models} />
        <VideoGenModelCard models={models} />
        <AudioGenModelCard models={models} />
        <MusicGenModelCard models={models} />
        <TranscriptionModelCard models={models} />
      </div>
    </div>
  );
};
