import { useState, type DragEvent } from 'react';
import type { AgentDetail, Model } from '@dojo/shared';
import { AgentCard } from './AgentCard';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';
import { Button, Question } from './ui';

interface GroupCardProps {
  group: api.AgentGroup;
  agents: AgentDetail[];
  models: Model[];
  providerNameById: Record<string, string>;
  onReload: () => void;
}

export const GroupCard = ({ group, agents, models, providerNameById, onReload }: GroupCardProps) => {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description ?? '');
  const [dreamerIgnore, setDreamerIgnore] = useState(group.dreamerIgnore === true);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const handleSave = async () => {
    const res = await api.updateGroupApi(group.id, { name, description, dreamerIgnore });
    if (!res.ok) {
      toast.error(res.error || 'The squad could not be saved.');
      return;
    }
    setEditing(false);
    onReload();
  };

  const handleDelete = async () => {
    const res = await api.deleteGroupApi(group.id);
    if (!res.ok) {
      toast.error(res.error || 'The squad could not be deleted.');
      setConfirmDelete(false);
      return;
    }
    onReload();
  };

  const [dragOver, setDragOver] = useState(false);
  const isSystem = group.id === 'system-group';

  const handleDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (isSystem) return; // Can't drop into system group
    const agentId = e.dataTransfer.getData('agent-id');
    if (agentId) {
      const res = await api.assignAgentToGroupApi(agentId, group.id);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      onReload();
    }
  };

  return (
    <section
      className="group"
      style={dragOver && !isSystem ? { outline: '2px solid var(--focus)', outlineOffset: 6, borderRadius: 8 } : undefined}
      onDragOver={(e) => { if (!isSystem) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      <div className="group__head">
        <div style={{ minWidth: 0, flex: 1 }}>
          {editing ? (
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              aria-label="Squad name"

              style={{ width: 240, maxWidth: '100%', marginBottom: 8 }}
            />
          ) : (
            <div className="t-title">{group.name}</div>
          )}
          {editing ? (
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              aria-label="Squad description"

              rows={2}
              className="max-w-[420px]"
            />
          ) : (
            group.description && <div className="t-desc mt-1">{group.description}</div>
          )}
          {editing && (
            <label className="t-desc text-ink-2 flex items-center gap-2 mt-2">
              <input
                type="checkbox"
                checked={dreamerIgnore}
                onChange={(e) => setDreamerIgnore(e.target.checked)}
              />
              Keep out of the Vault (the Dreamer learns nothing from these chats)
            </label>
          )}
          {!editing && group.dreamerIgnore === true && (
            <div className="group__note">Kept out of the Vault.</div>
          )}
        </div>

        <div className="group__side">
          <span>{agents.length} agent{agents.length !== 1 ? 's' : ''}</span>
          {editing ? (
            <>
              <Button kind="word" small onClick={handleSave}>Save</Button>
              <Button kind="word" small onClick={() => setEditing(false)}>Cancel</Button>
            </>
          ) : !isSystem ? (
            <>
              <Button kind="word" small onClick={() => setEditing(true)}>Edit</Button>
              <Button kind="danger" small onClick={() => setConfirmDelete(true)}>Delete</Button>
            </>
          ) : null}
        </div>
        {confirmDelete && <Question ask="Delete this squad?" yes="Yes, delete" onYes={handleDelete} onCancel={() => setConfirmDelete(false)} />}
      </div>

      {agents.length === 0 ? (
        <p className="empty mt-4">
          {isSystem ? 'No agents in this squad.' : dragOver ? 'Drop here to add to this squad' : 'No agents yet. Drag one here.'}
        </p>
      ) : (
        <div className="cards">
          {agents.map((agent, i) => (
            <AgentCard key={agent.id} agent={agent} models={models} providerNameById={providerNameById} onModelChanged={onReload} index={i} />
          ))}
        </div>
      )}
    </section>
  );
};
