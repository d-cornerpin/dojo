export const AgentModelOption = ({ model: m, label, helper }: { model: { id: string; notForAgents?: string | null; notForHelpers?: string | null }; label: string; helper?: boolean }) => {
  const reason = helper ? m.notForHelpers : m.notForAgents;
  return <option value={m.id} disabled={!!reason}>{label}{reason ? ` (${reason})` : ''}</option>;
};

/** What a model is called in every picker: its name, with its provider's name in brackets when known. */
export const modelLabel = (m: { name: string; providerId: string }, providerNames: Record<string, string>): string =>
  `${m.name}${providerNames[m.providerId] ? ` (${providerNames[m.providerId]})` : ''}`;
