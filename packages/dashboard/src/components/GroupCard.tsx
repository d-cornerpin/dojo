import { Question } from './Question';
import { useState, type DragEvent } from 'react';
import type { AgentDetail, Model } from '@dojo/shared';
import { AgentCard } from './AgentCard';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';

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
      style={dragOver && !isSystem ? { outline: '2px solid var(--dojo3-focus)', outlineOffset: 6, borderRadius: 8 } : undefined}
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
              className="field"
              style={{ width: 240, maxWidth: '100%', marginBottom: 8 }}
            />
          ) : (
            <div className="group__title">{group.name}</div>
          )}
          {editing ? (
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              aria-label="Squad description"
              className="field"
              rows={2}
              style={{ width: '100%', maxWidth: 420, height: 'auto', borderRadius: 12, padding: '8px 12px', lineHeight: 1.5, display: 'block' }}
            />
          ) : (
            group.description && <div className="group__desc">{group.description}</div>
          )}
          {editing && (
            <label style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 }} className="text-secondary">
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
              <button type="button" className="group__action" onClick={handleSave}>Save</button>
              <button type="button" className="group__action" onClick={() => setEditing(false)}>Cancel</button>
            </>
          ) : !isSystem ? (
            <>
              <button type="button" className="group__action" onClick={() => setEditing(true)}>Edit</button>
              {confirmDelete ? (
                <Question onCancel={() => setConfirmDelete(false)}>
                  <span>Delete this squad?</span>
                  <button type="button" className="group__action" onClick={() => setConfirmDelete(false)}>Cancel</button>
                  <button type="button" className="group__action" style={{ color: 'var(--dojo3-rust)' }} onClick={handleDelete}>Yes, delete</button>
                </Question>
              ) : (
                <button type="button" className="group__action" onClick={() => setConfirmDelete(true)}>Delete</button>
              )}
            </>
          ) : null}
        </div>
      </div>

      {agents.length === 0 ? (
        <p className="text-tertiary" style={{ fontSize: 12, padding: '16px 2px 2px' }}>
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
