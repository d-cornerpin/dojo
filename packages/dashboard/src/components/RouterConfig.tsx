import { useState, useEffect } from 'react';
import * as api from '../lib/api';
import { RouterUsage } from './RouterUsage';
import { AgentModelOption } from './AgentModelOption';

interface TierModel {
  modelId: string;
  modelName: string;
  providerName?: string;
  priority: number;
}

interface Tier {
  id: string;
  name: string;
  description: string;
  models: TierModel[];
}

interface Dimension {
  id: string;
  name: string;
  weight: number;
  isEnabled: boolean;
}

interface RouterConfigData {
  tiers: Tier[];
  dimensions: Dimension[];
}

interface AvailableModel {
  id: string;
  name: string;
  api_model_id: string;
  provider_name: string;
  provider_type: string;
}

interface RouterConfigProps {
  config: RouterConfigData;
  onUpdateTierModels: (tierId: string, models: Array<{ modelId: string; priority: number }>) => Promise<void>;
  onUpdateDimension: (dimensionId: string, updates: { weight?: number; isEnabled?: boolean }) => Promise<void>;
}

export const RouterConfig = ({ config, onUpdateTierModels, onUpdateDimension }: RouterConfigProps) => {
  const [availableModels, setAvailableModels] = useState<AvailableModel[]>([]);

  const loadAvailableModels = async () => {
    const result = await api.getAvailableRouterModels();
    if (result.ok) {
      setAvailableModels(result.data);
    }
  };

  useEffect(() => {
    loadAvailableModels();
  }, []);

  const handleTierUpdate = async (tierId: string, models: Array<{ modelId: string; priority: number }>) => {
    await onUpdateTierModels(tierId, models);
    // Refresh available models since assignment changed
    await loadAvailableModels();
  };

  return (
    <>
      {/* The 'system' tier is not router-related: it is the Dojo's own writer, installed by setup. */}
      {config.tiers.filter((tier) => tier.id !== 'system').map((tier) => (
        <TierPanel
          key={tier.id}
          tier={tier}
          availableModels={availableModels}
          onUpdate={(models) => handleTierUpdate(tier.id, models)}
        />
      ))}

      <RouterUsage />

      <div className="tile">
        <h3 className="scard__title">Keyword backup weights</h3>
        <p className="scard__desc">Used only when the router can&apos;t match by meaning.</p>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left">
              <th className="py-2">Signal</th>
              <th className="py-2 w-24">Weight</th>
              <th className="py-2 w-14">On</th>
            </tr>
          </thead>
          <tbody>
            {config.dimensions.map((dim) => (
              <DimensionRow
                key={dim.id}
                dimension={dim}
                onUpdate={(updates) => onUpdateDimension(dim.id, updates)}
              />
            ))}
            {config.dimensions.length === 0 && (
              <tr>
                <td colSpan={3} className="py-4 text-center fhelp">Nothing to weigh yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
};

const TierPanel = ({
  tier,
  availableModels,
  onUpdate,
}: {
  tier: Tier;
  availableModels: AvailableModel[];
  onUpdate: (models: Array<{ modelId: string; priority: number }>) => Promise<void>;
}) => {
  const [saving, setSaving] = useState(false);
  const [showAddDropdown, setShowAddDropdown] = useState(false);

  const sortedModels = [...tier.models].sort((a, b) => a.priority - b.priority);

  const selectableModels = availableModels
    .filter((m) => !tier.models.some((tm: { modelId: string }) => tm.modelId === m.id));

  const handleMoveUp = async (index: number) => {
    if (index === 0) return;
    const models = [...sortedModels];
    [models[index - 1], models[index]] = [models[index], models[index - 1]];
    const updated = models.map((m, i) => ({ modelId: m.modelId, priority: i }));
    setSaving(true);
    await onUpdate(updated);
    setSaving(false);
  };

  const handleMoveDown = async (index: number) => {
    if (index === sortedModels.length - 1) return;
    const models = [...sortedModels];
    [models[index], models[index + 1]] = [models[index + 1], models[index]];
    const updated = models.map((m, i) => ({ modelId: m.modelId, priority: i }));
    setSaving(true);
    await onUpdate(updated);
    setSaving(false);
  };

  const handleRemove = async (index: number) => {
    const models = sortedModels.filter((_, i) => i !== index);
    const updated = models.map((m, i) => ({ modelId: m.modelId, priority: i }));
    setSaving(true);
    await onUpdate(updated);
    setSaving(false);
  };

  const handleAdd = async (modelId: string) => {
    const newPriority = sortedModels.length;
    const updated = [
      ...sortedModels.map((m, i) => ({ modelId: m.modelId, priority: i })),
      { modelId, priority: newPriority },
    ];
    setSaving(true);
    setShowAddDropdown(false);
    await onUpdate(updated);
    setSaving(false);
  };

  return (
    <div className="tile">
      <h3 className="scard__title">{tier.name}</h3>
      {tier.description && <p className="scard__desc">{tier.description}</p>}

      {sortedModels.length === 0 ? (
        <p className="fhelp mb-3">No models yet.</p>
      ) : (
        <div className="space-y-1 mb-3">
          {sortedModels.map((model, index) => (
            <div key={model.modelId} className="flex items-center gap-1 py-1">
              <span className="fhelp w-4 text-center font-mono" style={{ marginTop: 0 }}>{index + 1}</span>
              <div className="flex-1 min-w-0 break-words text-xs text-ui/70">
                {model.modelName}
                {model.providerName && <span className="text-ui/40"> ({model.providerName})</span>}
              </div>
              <button type="button" onClick={() => handleMoveUp(index)} disabled={index === 0 || saving} className="btn btn--sm" title="Move up" aria-label={`Move ${model.modelName} up`}>
                &#9650;
              </button>
              <button type="button" onClick={() => handleMoveDown(index)} disabled={index === sortedModels.length - 1 || saving} className="btn btn--sm" title="Move down" aria-label={`Move ${model.modelName} down`}>
                &#9660;
              </button>
              <button type="button" onClick={() => handleRemove(index)} disabled={saving} className="btn btn--sm btn--danger" title="Remove from tier" aria-label={`Remove ${model.modelName}`}>
                &times;
              </button>
            </div>
          ))}
        </div>
      )}

      {showAddDropdown ? (
        <div className="space-y-2">
          {selectableModels.length === 0 ? (
            <p className="fhelp">No more models. Turn some on in Models.</p>
          ) : (
            <select
              defaultValue=""
              onChange={(e) => {
                if (e.target.value) handleAdd(e.target.value);
              }}
              disabled={saving}
              aria-label={`Add a model to ${tier.name}`}
              className="finput field--select"
            >
              <option value="" disabled>Select a model...</option>
              {selectableModels.map((m) => <AgentModelOption key={m.id} model={m} label={`${m.name} (${m.provider_name})`} />)}
            </select>
          )}
          <button type="button" onClick={() => setShowAddDropdown(false)} className="btn btn--sm">
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => setShowAddDropdown(true)} disabled={saving} className="btn btn--sm">
          Add model
        </button>
      )}
    </div>
  );
};

const DimensionRow = ({
  dimension,
  onUpdate,
}: {
  dimension: Dimension;
  onUpdate: (updates: { weight?: number; isEnabled?: boolean }) => Promise<void>;
}) => {
  const [weight, setWeight] = useState(dimension.weight.toString());
  const [saving, setSaving] = useState(false);

  const handleWeightSave = async () => {
    const val = parseFloat(weight);
    if (isNaN(val) || val < 0 || val > 1) return;
    setSaving(true);
    await onUpdate({ weight: val });
    setSaving(false);
  };

  const handleToggle = async () => {
    setSaving(true);
    await onUpdate({ isEnabled: !dimension.isEnabled });
    setSaving(false);
  };

  return (
    <tr className="border-t border-ui/[0.06]">
      <td className="py-2 pr-2 break-words">
        <span className={`text-sm ${dimension.isEnabled ? 'text-ui/70' : 'text-ui/40'}`}>
          {dimension.name}
        </span>
      </td>
      <td className="py-2 pr-2">
        <input
          type="number"
          step="0.05"
          min="0"
          max="1"
          aria-label={`${dimension.name} weight`}
          value={weight}
          onChange={(e) => setWeight(e.target.value)}
          onBlur={handleWeightSave}
          disabled={!dimension.isEnabled || saving}
          className="finput disabled:opacity-60"
        />
      </td>
      <td className="py-2">
        <button
          type="button"
          role="switch"
          aria-checked={dimension.isEnabled}
          aria-label={`Use ${dimension.name}`}
          onClick={handleToggle}
          disabled={saving}
          className={`switch ${dimension.isEnabled ? 'is-on' : ''}`}
        />
      </td>
    </tr>
  );
};
