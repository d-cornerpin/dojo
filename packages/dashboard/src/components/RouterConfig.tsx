import { useState, useEffect } from 'react';
import * as api from '../lib/api';
import { RouterUsage } from './RouterUsage';
import { AgentModelOption } from './AgentModelOption';
import { Button, FoldCard, Icon, Select, Switch } from './ui';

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
  onUpdateDimension: (dimensionId: string, updates: { weight?: number; isEnabled?: boolean }) => Promise<boolean>;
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

      <FoldCard name="Keyword backup weights" closed={<p className="t-desc">Used only when the router can&apos;t match by meaning.</p>}>
        <p className="t-desc mb-3">Used only when the router can&apos;t match by meaning.</p>
        <table className="w-full t-body">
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
                <td colSpan={3} className="py-4 text-center t-desc">Nothing to weigh yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </FoldCard>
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
    await onUpdate(updated);
    setSaving(false);
  };

  return (
    <FoldCard
      name={tier.name}
      needs={sortedModels.length === 0 && <p className="t-desc">No models yet.</p>}
      closed={sortedModels.length > 0 && (
        <p className="t-desc break-words">
          {sortedModels.length === 1 ? `1 model, ${sortedModels[0].modelName}` : `${sortedModels.length} models, ${sortedModels[0].modelName} first`}
        </p>
      )}
    >
      {tier.description && <p className="t-desc mb-3">{tier.description}</p>}

      {sortedModels.length > 0 && (
        <div className="space-y-1 mb-3">
          {sortedModels.map((model, index) => (
            <div key={model.modelId} className="flex items-center gap-1 py-1">
              <span className="t-value w-4 text-center">{index + 1}</span>
              <div className="flex-1 min-w-0 break-words t-desc text-ink-2">
                {model.modelName}
                {model.providerName && <span className="text-ink-3"> ({model.providerName})</span>}
              </div>
              <Button kind="icon" small tip="Move up" onClick={() => handleMoveUp(index)} disabled={index === 0 || saving} aria-label={`Move ${model.modelName} up`}><Icon name="up" small /></Button>
              <Button kind="icon" small tip="Move down" onClick={() => handleMoveDown(index)} disabled={index === sortedModels.length - 1 || saving} aria-label={`Move ${model.modelName} down`}><Icon name="down" small /></Button>
              <Button kind="icon" small tip="Remove from tier" onClick={() => handleRemove(index)} disabled={saving} aria-label={`Remove ${model.modelName}`}><Icon name="x" small /></Button>
            </div>
          ))}
        </div>
      )}

      {selectableModels.length === 0 ? (
        <p className="t-desc">No more models. Turn some on in Models.</p>
      ) : (
        <Select value="" onChange={(e) => { if (e.target.value) handleAdd(e.target.value); }} disabled={saving} aria-label={`Add a model to ${tier.name}`}>
          <option value="" disabled>Add a model...</option>
          {selectableModels.map((m) => <AgentModelOption key={m.id} model={m} label={`${m.name} (${m.provider_name})`} />)}
        </Select>
      )}
    </FoldCard>
  );
};

const DimensionRow = ({
  dimension,
  onUpdate,
}: {
  dimension: Dimension;
  onUpdate: (updates: { weight?: number; isEnabled?: boolean }) => Promise<boolean>;
}) => {
  const [weight, setWeight] = useState(dimension.weight.toString());
  const [saving, setSaving] = useState(false);

  const handleWeightSave = async () => {
    const val = parseFloat(weight);
    setSaving(true);
    // A weight that was not saved gives way to the stored one.
    const saved = val >= 0 && val <= 1 && await onUpdate({ weight: val });
    if (!saved) setWeight(dimension.weight.toString());
    setSaving(false);
  };

  const handleToggle = async () => {
    setSaving(true);
    await onUpdate({ isEnabled: !dimension.isEnabled });
    setSaving(false);
  };

  return (
    <tr className="border-t border-hair">
      <td className="py-2 pr-2 break-words">
        <span className={`t-body ${dimension.isEnabled ? 'text-ink-2' : 'text-ink-3'}`}>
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
          className="disabled:opacity-60"
        />
      </td>
      <td className="py-2">
        <Switch label={`Use ${dimension.name}`} on={dimension.isEnabled} onChange={handleToggle} disabled={saving} />
      </td>
    </tr>
  );
};
