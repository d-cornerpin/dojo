import { useState, type DragEvent } from 'react';
import type { AgentDetail, Model } from '@dojo/shared';
import * as api from '../lib/api';
import { useEscape } from '../lib/escape';
import { useToast } from '../hooks/useToast';
import { usePhone } from '../hooks/useViewport';
import { AgentCard } from './AgentCard';
import { Button, Cards, Check, Icon, Question } from './ui';

interface GroupCardProps {
  /** null: the agents in no squad. */
  group: api.AgentGroup | null;
  agents: AgentDetail[];
  /** How many agents the page's largest squad has: every squad stands in the same columns. */
  most: number;
  models: Model[];
  providerNameById: Record<string, string>;
  openAgentId: string | null;
  onOpenAgent: (id: string | null) => void;
  onReload: () => Promise<void>;
}

/** A squad: its name over its agents' cards. The name opens what it is for and how to change it; an agent dropped
 *  anywhere on it joins it (or, on the agents in no squad, leaves its own). */
export const GroupCard = ({ group, agents, most, models, providerNameById, openAgentId, onOpenAgent, onReload }: GroupCardProps) => {
  const toast = useToast();
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  useEscape(open, () => setOpen(false));
  const isSystem = group?.id === 'system-group';

  const handleDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const agentId = e.dataTransfer.getData('agent-id');
    if (isSystem || !agentId) return;
    const res = await api.assignAgentToGroupApi(agentId, group?.id ?? null);
    if (res.ok) void onReload(); else toast.error(res.error ?? 'The agent could not be moved.');
  };

  return (
    <section
      className="squad"
      data-over={dragOver}
      onDragOver={(e) => { if (!isSystem) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => void handleDrop(e)}
    >
      <button type="button" className="t-label squad__name" aria-expanded={open} onClick={() => setOpen(!open)}>
        {group?.name ?? 'Unassigned'} <Icon name={open ? 'down' : 'right'} small />
      </button>
      {open && (group ? <SquadMore group={group} fixed={isSystem} onReload={onReload} />
        : <p className="t-body mt-2">Agents in no squad.{!phone && ' Drag one here to take it out of its squad.'}</p>)}
      <Cards small most={most} className="mt-2.5">
        {agents.map((agent, i) => (
          <AgentCard key={agent.id} agent={agent} models={models} providerNameById={providerNameById} onModelChanged={onReload} index={i}
            open={openAgentId === agent.id} onToggle={() => onOpenAgent(openAgentId === agent.id ? null : agent.id)} />
        ))}
        {agents.length === 0 && <p className="empty">{!isSystem && !phone ? 'Drag an agent here' : 'No agents yet'}</p>}
      </Cards>
    </section>
  );
};

/** What a squad is for, with the way to change or delete it (the Dojo's own squad stays as it is). */
const SquadMore = ({ group, fixed, onReload }: { group: api.AgentGroup; fixed: boolean; onReload: () => void }) => {
  const toast = useToast();
  const [doing, setDoing] = useState<'edit' | 'delete' | null>(null);

  const handleDelete = async () => {
    const res = await api.deleteGroupApi(group.id);
    if (res.ok) { onReload(); return; }
    toast.error(res.error || 'The squad could not be deleted.');
    setDoing(null);
  };

  if (doing === 'edit') return <SquadEditor group={group} onClose={() => setDoing(null)} onReload={onReload} />;
  return (
    <div className="flex flex-wrap items-center gap-x-1 mt-2 max-w-4xl">
      <p className="t-body mr-3">{group.description} {group.dreamerIgnore && 'Kept out of the Vault.'}</p>
      {!fixed && <Button kind="word" small onClick={() => setDoing('edit')}>Edit</Button>}
      {!fixed && <Button kind="danger" small onClick={() => setDoing('delete')}>Delete</Button>}
      {doing === 'delete' && <Question ask="Delete this squad?" yes="Yes, delete" onYes={() => void handleDelete()} onCancel={() => setDoing(null)} />}
    </div>
  );
};

const SquadEditor = ({ group, onClose, onReload }: { group: api.AgentGroup; onClose: () => void; onReload: () => void }) => {
  const toast = useToast();
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description ?? '');
  const [dreamerIgnore, setDreamerIgnore] = useState(group.dreamerIgnore === true);
  useEscape(true, onClose);

  const handleSave = async () => {
    const res = await api.updateGroupApi(group.id, { name, description, dreamerIgnore });
    if (!res.ok) {
      toast.error(res.error || 'The squad could not be saved.');
      return;
    }
    onClose();
    onReload();
  };

  return (
    <div className="grid gap-2 mt-2 max-w-[420px]">
      <input value={name} onChange={(e) => setName(e.target.value)} autoFocus aria-label="Squad name" />
      <textarea value={description} onChange={(e) => setDescription(e.target.value)} aria-label="Squad description" />
      <Check label="Keep out of the Vault" hint="The Dreamer learns nothing from these chats." checked={dreamerIgnore} onChange={setDreamerIgnore} />
      <div className="flex gap-1">
        <Button small onClick={() => void handleSave()}>Save</Button>
        <Button kind="word" small onClick={onClose}>Cancel</Button>
      </div>
    </div>
  );
};
