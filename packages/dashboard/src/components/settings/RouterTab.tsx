// ── Settings → The Router tab: tier models, dimensions and the live router test.

import { useState, useEffect } from 'react';
import * as api from '../../lib/api';
import { useToast } from '../../hooks/useToast';
import { RouterConfig } from '../RouterConfig';
import { RouterTest } from '../RouterTest';
import { RouterWindowSection, type RouterWindowData } from './RouterWindowSection';
import { Cards, LoadFailed, Loading } from '../ui';



interface RouterConfigData {
  tiers: Array<{
    id: string;
    name: string;
    description: string;
    models: Array<{ modelId: string; modelName: string; providerName?: string; priority: number }>;
  }>;
  dimensions: Array<{
    id: string;
    name: string;
    weight: number;
    isEnabled: boolean;
  }>;
}

export const RouterTab = () => {
  const toast = useToast();
  const [config, setConfig] = useState<RouterConfigData | null>(null);
  const [routerWindow, setRouterWindow] = useState<RouterWindowData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadConfig = async () => {
    const result = await api.getRouterConfig();
    if (result.ok) {
      const tiers = result.data.tiers.map(({ id, displayName, description, models }) => ({
        id, name: displayName, description: description ?? '', models,
      }));
      const dimensions = result.data.dimensions.map(({ id, displayName, weight, isEnabled }) => ({
        id, name: displayName, weight, isEnabled,
      }));
      setConfig({ tiers, dimensions });
      setRouterWindow(result.data.window);
    } else {
      setLoadError(result.error);
    }
    setLoading(false);
  };

  useEffect(() => {
    loadConfig();
  }, []);

  const handleUpdateTierModels = async (
    tierId: string,
    models: Array<{ modelId: string; priority: number }>,
  ) => {
    const res = await api.updateTierModels(tierId, models);
    if (!res.ok) toast.error(res.error ?? 'The tier could not be saved.');   // e.g. the memory-fit refusal
    await loadConfig();
  };

  const handleUpdateDimension = async (
    dimensionId: string,
    updates: { weight?: number; isEnabled?: boolean },
  ) => {
    const res = await api.updateDimension(dimensionId, updates);
    if (!res.ok) toast.error(res.error ?? 'The routing change could not be saved.');   // e.g. the weights-must-sum refusal
    await loadConfig();
    return res.ok;
  };

  const handleTest = async (prompt: string) => {
    const result = await api.testRouter(prompt);
    if (result.ok) return result.data;
    return { error: result.error ?? 'The router test could not be run.' };
  };

  if (loading) return <Loading />;
  if (!config) return <LoadFailed what="the router settings" error={loadError} onRetry={() => void loadConfig()} />;

  return (
    <Cards>
      <RouterWindowSection routerWindow={routerWindow} />
      <RouterConfig
        config={config}
        onUpdateTierModels={handleUpdateTierModels}
        onUpdateDimension={handleUpdateDimension}
      />
      <RouterTest onTest={handleTest} />
    </Cards>
  );
};
