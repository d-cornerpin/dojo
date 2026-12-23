// ── Settings → The Router tab: tier models, dimensions and the live router test.

import { useState, useEffect } from 'react';
import * as api from '../../lib/api';
import { useToast } from '../../hooks/useToast';
import { RouterConfig } from '../RouterConfig';
import { RouterTest } from '../RouterTest';
import { RouterWindowSection, type RouterWindowData } from './RouterWindowSection';
import { Loading, Note } from '../ui';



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

  const loadConfig = async () => {
    const result = await api.getRouterConfig();
    if (result.ok) {
      const data = result.data as Record<string, unknown>;
      const tiers = (data.tiers as Array<Record<string, unknown>>).map((t) => ({
        id: t.id as string,
        name: (t.displayName ?? t.name) as string,
        description: (t.description ?? '') as string,
        models: (t.models ?? []) as Array<{ modelId: string; modelName: string; providerName?: string; priority: number }>,
      }));
      const dimensions = (data.dimensions as Array<Record<string, unknown>>).map((d) => ({
        id: d.id as string,
        name: (d.displayName ?? d.name) as string,
        weight: d.weight as number,
        isEnabled: d.isEnabled as boolean,
      }));
      setConfig({ tiers, dimensions });
      setRouterWindow((data.window ?? null) as RouterWindowData | null);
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
  };

  const handleTest = async (prompt: string) => {
    const result = await api.testRouter(prompt);
    if (result.ok) return result.data;
    return { error: result.error ?? 'The router test could not be run.' };
  };

  if (loading) return <Loading />;
  if (!config) return <Note kind="error" className="mb-3">Could not load the router settings. Nothing has been changed.</Note>;

  return (
    <div className="scards">
      <RouterWindowSection routerWindow={routerWindow} />
      <RouterConfig
        config={config}
        onUpdateTierModels={handleUpdateTierModels}
        onUpdateDimension={handleUpdateDimension}
      />
      <RouterTest onTest={handleTest} />
    </div>
  );
};
