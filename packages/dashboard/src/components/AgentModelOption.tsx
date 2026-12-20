export const AgentModelOption = ({ model: m, label, helper }: { model: { id: string; notForAgents?: string | null; notForHelpers?: string | null }; label: string; helper?: boolean }) => {
  const reason = helper ? m.notForHelpers : m.notForAgents;
  return <option value={m.id} disabled={!!reason}>{label}{reason ? ` (${reason})` : ''}</option>;
};
