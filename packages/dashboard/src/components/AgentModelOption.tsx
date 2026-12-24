import type { SelectHTMLAttributes } from 'react';
import type { AgentDetail, Model } from '@dojo/shared';
import { Select } from './ui';

export const AgentModelOption = ({ model: m, label, helper }: { model: { id: string; notForAgents?: string | null; notForHelpers?: string | null }; label: string; helper?: boolean }) => {
  const reason = helper ? m.notForHelpers : m.notForAgents;
  return <option value={m.id} disabled={!!reason}>{label}{reason ? ` (${reason})` : ''}</option>;
};

/** What a model is called in every picker: its name, with its provider's name in brackets when known. */
export const modelLabel = (m: { name: string; providerId: string }, providerNames: Record<string, string>): string =>
  `${m.name}${providerNames[m.providerId] ? ` (${providerNames[m.providerId]})` : ''}`;

/** The one pulldown for an agent's model. A model the list no longer offers still shows as the agent's own. */
export const AgentModelSelect = ({ agent, value, models, providerNameById, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & {
  agent?: AgentDetail; value: string; models: Model[]; providerNameById: Record<string, string>;
}) => (
  <Select aria-label="Model" value={value} {...rest}>
    {children}
    {agent && value !== 'auto' && !models.some((m) => m.id === value) && <option value={value} hidden>{agent.model?.name ?? 'No model selected'}</option>}
    <option value="auto">Auto (Smart Router)</option>
    {models.map((m) => <AgentModelOption key={m.id} model={m} helper={agent?.isHelper} label={modelLabel(m, providerNameById)} />)}
  </Select>
);
