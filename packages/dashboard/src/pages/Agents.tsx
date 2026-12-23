import { Question } from '../components/Question';
import { useState, useEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { AgentDetail, Model } from '@dojo/shared';
import { DEFAULT_SUBAGENT_PERMISSIONS } from '@dojo/shared';
import type { WsEvent, AgentStatusEvent, AgentTerminatedEvent } from '@dojo/shared';
import * as api from '../lib/api';
import { formatDateShort } from '../lib/dates';
import { useWebSocket } from '../hooks/useWebSocket';
import { useToast } from '../hooks/useToast';
import { AgentCard } from '../components/AgentCard';
import { GroupCard } from '../components/GroupCard';
import { PermissionsEditor } from '../components/PermissionsEditor';
import { createAgentAccess, readLegacyAccess } from '../lib/manifest-edits';
import { TechniqueSelector } from '../components/TechniqueSelector';
import { ModalShell } from '../components/ModalShell';
import { PanelHead } from '../components/PanelHead';
import { AgentModelOption, modelLabel } from '../components/AgentModelOption';
import { isListedAgentModel } from '../lib/role-models';

// ── Create Agent Modal ──

const CreateAgentModal = ({
  models,
  providerNameById,
  groups: availableGroups,
  onClose,
  onCreate,
}: {
  models: Model[];
  providerNameById: Record<string, string>;
  groups: api.AgentGroup[];
  onClose: () => void;
  onCreate: () => void;
}) => {
  const [name, setName] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [modelId, setModelId] = useState(models.length > 0 ? models[0].id : '');
  const [timeout, setTimeout_] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [classification, setClassification] = useState<'apprentice' | 'ronin'>('apprentice');
  const [showPerms, setShowPerms] = useState(false);
  // Starts from the server's helper default and sends permissions only if the owner changes one.
  const [initialAccess] = useState(() => readLegacyAccess(DEFAULT_SUBAGENT_PERMISSIONS, undefined, false, null));
  const [access, setAccess] = useState(initialAccess);
  const [saving, setSaving] = useState(false);
  const [equippedTechniques, setEquippedTechniques] = useState<string[]>([]);
  const toast = useToast();

  const handleCreate = async () => {
    if (!name.trim() || !systemPrompt.trim()) return;
    setSaving(true);

    const createData: Record<string, unknown> = {
      name: name.trim(),
      systemPrompt: systemPrompt.trim(),
      modelId: modelId || undefined,
      timeout: timeout ? Number(timeout) : undefined,
      ...createAgentAccess(initialAccess, access),
      classification,
      groupId: selectedGroupId || undefined,
      equippedTechniques: equippedTechniques.length > 0 ? equippedTechniques : undefined,
    };
    const result = await api.createAgent(createData as unknown as Parameters<typeof api.createAgent>[0]);

    if (result.ok) {
      onCreate();
      onClose();
    } else {
      toast.error(result.error ?? 'The agent could not be created.');
    }
    setSaving(false);
  };

  return (
    <ModalShell
      onClose={onClose}
      label="Recruit agent"
      backdropClassName="glass-modal-backdrop"
      panelClassName="glass-modal p-6 max-w-2xl w-full mx-4 max-h-[85vh] overflow-y-auto"
      closeOnEscape={!saving}
      closeOnBackdrop={false}
    >
        <h3 className="text-lg font-semibold text-ui mb-4 pr-8">Recruit agent</h3>

        <div className="space-y-4">
          <label className="block">
            <span className="flabel">Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Agent name" className="finput" />
          </label>

          <label className="block">
            <span className="flabel">System prompt</span>
            <textarea
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder="Instructions for the agent..."
              rows={6}
              className="finput"
              style={{ height: 'auto', lineHeight: 1.55, padding: '10px 12px', resize: 'vertical' }}
            />
          </label>

          <div className="flex flex-wrap gap-4">
            <label className="flex-1 min-w-0">
              <span className="flabel">Model</span>
              <select value={modelId} onChange={(e) => setModelId(e.target.value)} className="finput field--select">
                <option value="">No model selected</option>
                <option value="auto">Auto (Smart Router)</option>
                {models.map((m) => <AgentModelOption key={m.id} model={m} label={modelLabel(m, providerNameById)} />)}
              </select>
            </label>
            <label className="w-40">
              <span className="flabel">Time limit (seconds)</span>
              <input value={timeout} onChange={(e) => setTimeout_(e.target.value)} placeholder="None" type="number" min="0" className="finput" />
            </label>
          </div>

          <div role="group" aria-label="Rank">
            <span className="flabel">Rank</span>
            {([
              ['apprentice', 'Apprentice', 'Dismisses itself, and can time out.'],
              ['ronin', 'Ronin', 'Stays after restarts. Only you can dismiss it.'],
            ] as const).map(([value, rank, about]) => (
              <button
                key={value}
                type="button"
                aria-pressed={classification === value}
                onClick={() => setClassification(value)}
                className={`radio-card w-full text-left border-0 ${classification === value ? 'is-selected' : ''}`}
              >
                <span className="radio-card__dot" />
                <span>
                  <span className="radio-card__name block">{rank}</span>
                  <span className="radio-card__desc block">{about}</span>
                </span>
              </button>
            ))}
          </div>

          {availableGroups.length > 0 && (
            <label className="block">
              <span className="flabel">Squad</span>
              <select value={selectedGroupId} onChange={(e) => setSelectedGroupId(e.target.value)} className="finput field--select">
                <option value="">No squad</option>
                {availableGroups.filter(g => g.id !== 'system-group').map((g) => (
                  <option key={g.id} value={g.id}>{g.name}</option>
                ))}
              </select>
            </label>
          )}

          <div>
            <button type="button" aria-expanded={showPerms} onClick={() => setShowPerms(!showPerms)} className="link">
              {showPerms ? '\u25BE' : '\u25B8'} Permissions{!showPerms && ' (careful defaults)'}
            </button>
            {showPerms && (
              <div className="tile mt-3">
                <PermissionsEditor state={access} onChange={setAccess} />
              </div>
            )}
          </div>

          <div>
            <span className="flabel">Always in its head (techniques)</span>
            <TechniqueSelector selected={equippedTechniques} onChange={setEquippedTechniques} />
          </div>
        </div>

        <div className="flex gap-3 justify-end mt-6">
          <button type="button" onClick={onClose} className="btn">
            Cancel
          </button>
          <button
            type="button"
            onClick={handleCreate}
            disabled={saving || !name.trim() || !systemPrompt.trim()}
            className="btn btn--primary"
          >
            {saving ? 'Creating...' : 'Recruit agent'}
          </button>
        </div>
    </ModalShell>
  );
};

// ── Ended agent row ──

const TerminatedAgentRow = ({
  agent,
  onReload,
}: {
  agent: AgentDetail;
  onReload: () => void;
}) => {
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const pillClass = agent.status === 'terminated' ? 'pill--norm' : 'pill--down';
  const statusLabel = agent.status === 'terminated' ? 'Ended' : agent.status;

  const duration = agent.uptime > 0
    ? agent.uptime < 60
      ? `${agent.uptime}s`
      : agent.uptime < 3600
        ? `${Math.floor(agent.uptime / 60)}m`
        : `${Math.floor(agent.uptime / 3600)}h ${Math.floor((agent.uptime % 3600) / 60)}m`
    : '--';

  return (
    <div style={{ borderBottom: '1px solid rgba(140,116,84,.12)' }}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="w-full flex flex-wrap items-center gap-3 px-4 py-2.5 text-left bg-transparent border-0 cursor-pointer"
      >
        <span className="text-tertiary" style={{ fontSize: 11, width: 12 }}>{expanded ? '-' : '+'}</span>
        <span className="flex-1 min-w-0 break-words" style={{ fontSize: 13, color: 'var(--dojo3-ink-2)' }}>{agent.name}</span>
        <span className={`pill ${pillClass}`}><i className="dot" />{statusLabel}</span>
        <span className="text-tertiary" style={{ fontSize: 11 }}>{duration}</span>
        <span className="text-tertiary" style={{ fontSize: 11 }}>{agent.messageCount} msgs</span>
        <span className="text-tertiary" style={{ fontSize: 11 }}>{formatDateShort(agent.updatedAt)}</span>
      </button>

      {expanded && (
        <div className="flex flex-wrap items-center gap-3.5 px-4 pb-3 pt-0.5">
          <button
            type="button"
            className="link"
            onClick={(e) => { e.stopPropagation(); navigate(`/agents/${agent.id}`); }}
          >
            View
          </button>
          {agent.classification !== 'sensei' && (
            confirmDelete ? (
              <Question className="flex flex-wrap items-center gap-2" onCancel={() => { setConfirmDelete(false); setDeleteError(null); }}>
                <span style={{ fontSize: 11, color: 'var(--dojo3-rust)' }}>Delete {agent.name} for good?</span>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={(e) => { e.stopPropagation(); setConfirmDelete(false); setDeleteError(null); }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn--danger btn--sm"
                  onClick={async (e) => {
                    e.stopPropagation();
                    setDeleteError(null);
                    const res = await api.purgeAgent(agent.id);
                    if (res.ok) {
                      onReload();
                      setConfirmDelete(false);
                    } else {
                      setDeleteError(res.error);
                    }
                  }}
                >
                  Yes, delete
                </button>
              </Question>
            ) : (
              <button
                type="button"
                className="group__action"
                style={{ color: 'var(--dojo3-rust)' }}
                onClick={(e) => { e.stopPropagation(); setConfirmDelete(true); }}
              >
                Delete
              </button>
            )
          )}
          {deleteError && (
            <span role="alert" style={{ fontSize: 11, color: 'var(--dojo3-rust)' }}>{deleteError}</span>
          )}
          <span className="text-tertiary" style={{ fontSize: 11, marginLeft: 'auto' }}>
            Model: {agent.model?.name || 'None'}
          </span>
        </div>
      )}
    </div>
  );
};

// ── Main Component ──

export const Agents = () => {
  const navigate = useNavigate();
  const [agents, setAgents] = useState<AgentDetail[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [providerNameById, setProviderNameById] = useState<Record<string, string>>({});
  const [groups, setGroups] = useState<api.AgentGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [ollamaWarnings, setOllamaWarnings] = useState<api.OllamaLockWarning[]>([]);
  const [ollamaWarningExpanded, setOllamaWarningExpanded] = useState(false);
  const { subscribe, connectionStatus } = useWebSocket();
  const prevConnectionRef = useRef<typeof connectionStatus>('disconnected');
  const toast = useToast();

  const loadAgents = async () => {
    const [agentResult, groupResult] = await Promise.all([
      api.getAgents({ all: true }),
      api.getGroups(),
    ]);
    if (agentResult.ok) { setAgents(agentResult.data); setError(null); }
    else setError(agentResult.error);
    if (groupResult.ok) setGroups(groupResult.data);
  };

  const checkOllamaWarning = async () => {
    const result = await api.getOllamaLockStatus();
    // `request` casts the parsed JSON to its type without verifying it, so
    // `data.warnings` is only a server-side promise; this un-awaited read must tolerate its absence.
    const warnings = result.ok ? result.data?.warnings : undefined;
    setOllamaWarnings(Array.isArray(warnings) ? warnings : []);
  };

  useEffect(() => {
    const load = async () => {
      await loadAgents();
      const [modelsResult, providersResult] = await Promise.all([
        api.getModels(),
        api.getProviders(),
      ]);
      if (modelsResult.ok) {
        setModels(modelsResult.data.filter(isListedAgentModel));
      }
      if (providersResult.ok) {
        const map: Record<string, string> = {};
        for (const p of providersResult.data) map[p.id] = p.name;
        setProviderNameById(map);
      }
      setLoading(false);
      checkOllamaWarning();
    };
    load();
  }, []);

  useEffect(() => {
    const unsubCreated = subscribe('agent:created', () => { loadAgents(); });
    const unsubStatus = subscribe('agent:status', (event: WsEvent) => {
      const e = event as AgentStatusEvent;
      setAgents((prev) =>
        prev.map((a) =>
          a.id === e.agentId ? { ...a, status: e.status as AgentDetail['status'], parkedCause: e.parkedCause ?? null } : a,
        ),
      );
    });
    const unsubTerminated = subscribe('agent:terminated', (event: WsEvent) => {
      const e = event as AgentTerminatedEvent;
      setAgents((prev) =>
        prev.map((a) =>
          a.id === e.agentId ? { ...a, status: 'terminated' as const } : a,
        ),
      );
    });

    return () => { unsubCreated(); unsubStatus(); unsubTerminated(); };
  }, [subscribe]);

  // Re-fetch on WS reconnect: statuses broadcast during a disconnect window are
  // missed, and the grid would show stale state (an agent stuck on 'idle').
  useEffect(() => {
    const prev = prevConnectionRef.current;
    prevConnectionRef.current = connectionStatus;
    if (prev !== 'connected' && connectionStatus === 'connected') {
      loadAgents().catch(() => { /* best effort */ });
    }
  }, [connectionStatus]);

  const activeAgents = agents.filter(
    (a) => a.status !== 'terminated' && a.agentType !== 'archived'
  );
  const terminatedAgents = agents
    .filter((a) => a.status === 'terminated' && a.agentType !== 'archived')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const visibleTerminated = showAllHistory ? terminatedAgents : terminatedAgents.slice(0, 20);

  const handleClearHistory = async () => {
    const result = await api.archiveOldAgents();
    if (result.ok) {
      loadAgents();
    } else {
      // A clear the server refuses must say why, so the history is not shown as cleared.
      toast.error(result.error ?? 'The history could not be cleared.');
    }
  };

  if (loading) return <div className="loading-state">Loading...</div>;

  if (error && agents.length === 0) {
    return (
      <div className="stub">
        <p className="stub__line">Could not load your agents.</p>
        <p className="stub__line" style={{ color: 'var(--dojo3-rust)' }}>{error}</p>
        <button type="button" className="btn btn--sm" onClick={() => void loadAgents()}>Retry</button>
      </div>
    );
  }

  return (
    <>
      <PanelHead title="Agents" meta={`${activeAgents.length} agent${activeAgents.length !== 1 ? 's' : ''}`}>
        <button type="button" className="btn" onClick={() => navigate('/interagent')}>Agent Threads</button>
        <button type="button" className="btn" onClick={() => setShowCreateGroup(true)}>+ Form squad</button>
        <button type="button" className="btn btn--primary" onClick={() => setShowCreate(true)}>+ Recruit agent</button>
      </PanelHead>

      {error && <div className="note--warn">Could not refresh the agent list: {error}</div>}

      {/* One warning per machine with more local models in use than it can hold */}
      {ollamaWarnings.length > 0 && (
        <div className="mb-4">
          {ollamaWarnings.map((w) => (
            <div key={w.providerId} className="note--warn">
              {w.count} local models are in use on <b>{w.providerName}</b>, which runs {w.maxConcurrentModels} at a time. Some agents may wait.{' '}
              <button type="button" className="link" aria-expanded={ollamaWarningExpanded} onClick={() => setOllamaWarningExpanded(!ollamaWarningExpanded)}>
                {ollamaWarningExpanded ? 'Hide' : 'Learn more'}
              </button>
              {ollamaWarningExpanded && (
                <p className="mt-2">
                  In use there: {w.models.join(', ')}. To avoid waiting, give those agents one model, move some elsewhere,
                  or <Link to="/settings?tab=platform" className="link">raise the limit</Link> if that machine has enough memory.
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      {/* System Group first */}
      {groups.filter(g => g.id === 'system-group').map((group) => (
        <GroupCard key={group.id} group={group} agents={activeAgents.filter(a => a.groupId === group.id)} models={models} providerNameById={providerNameById} onReload={loadAgents} />
      ))}

      {/* User-created groups */}
      {groups.filter(g => g.id !== 'system-group').map((group) => (
        <GroupCard key={group.id} group={group} agents={activeAgents.filter(a => a.groupId === group.id)} models={models} providerNameById={providerNameById} onReload={loadAgents} />
      ))}

      {/* Ungrouped at the bottom, also a drop zone to remove from groups */}
      <UngroupedSection agents={activeAgents.filter(a => !a.groupId)} models={models} providerNameById={providerNameById} onReload={loadAgents} />

      {showCreateGroup && (
        <CreateGroupModal onClose={() => setShowCreateGroup(false)} onCreated={loadAgents} />
      )}

      {terminatedAgents.length > 0 && (
        <section className="group">
          <div className="group__head">
            <div>
              <button
                type="button"
                className="group__title"
                onClick={() => setHistoryExpanded(!historyExpanded)}
                style={{ background: 'transparent', border: 0, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <span style={{ fontSize: 10 }}>{historyExpanded ? '\u25BC' : '\u25B6'}</span>
                Recent history
              </button>
            </div>
            <div className="group__side">
              <span>{terminatedAgents.length} ended</span>
              {historyExpanded && (
                <button type="button" className="group__action" onClick={handleClearHistory}>
                  Clear older than 7 days
                </button>
              )}
            </div>
          </div>

          {historyExpanded && (
            <div className="tile" style={{ marginTop: 16, padding: 0, overflow: 'hidden' }}>
              {visibleTerminated.map((agent) => (
                <TerminatedAgentRow
                  key={agent.id}
                  agent={agent}
                  onReload={loadAgents}
                />
              ))}

              {terminatedAgents.length > 20 && !showAllHistory && (
                <div style={{ padding: '10px 16px', borderTop: '1px solid rgba(140,116,84,.14)' }}>
                  <button type="button" className="link" onClick={() => setShowAllHistory(true)}>
                    Show all {terminatedAgents.length} ended agents
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {showCreate && (
        <CreateAgentModal
          models={models}
          providerNameById={providerNameById}
          groups={groups}
          onClose={() => setShowCreate(false)}
          onCreate={loadAgents}
        />
      )}
    </>
  );
};

// ── New squad ──

const CreateGroupModal = ({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async () => {
    if (!name.trim()) return;
    setSaving(true);
    const result = await api.createGroupApi(name.trim(), description.trim());
    if (result.ok) {
      onCreated();
      onClose();
    } else {
      setError(result.error);
    }
    setSaving(false);
  };

  return (
    <ModalShell
      onClose={onClose}
      label="Form squad"
      backdropClassName="glass-modal-backdrop"
      panelClassName="glass-modal p-6 max-w-md w-full mx-4"
      closeOnEscape={!saving}
      closeOnBackdrop={false}
    >
        <h3 className="text-lg font-semibold text-ui mb-4 pr-8">Form squad</h3>
        <p className="fhelp mb-4">A squad gathers agents around a shared purpose. Each of them is told its description.</p>

        {error && <div className="note--bad">{error}</div>}

        <div className="space-y-4">
          <label className="block">
            <span className="flabel">Squad name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g., Research Team" className="finput" autoFocus />
          </label>
          <label className="block">
            <span className="flabel">Description</span>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What this squad does..." className="finput" style={{ height: 'auto', lineHeight: 1.5, padding: '8px 12px' }} rows={3} />
          </label>
        </div>

        <div className="flex gap-3 justify-end mt-6">
          <button type="button" onClick={onClose} className="btn">Cancel</button>
          <button type="button" onClick={handleCreate} disabled={saving || !name.trim()} className="btn btn--primary">
            {saving ? 'Creating...' : 'Form squad'}
          </button>
        </div>
    </ModalShell>
  );
};

// ── Agents in no squad (dropping one here takes it out of its squad) ──

const UngroupedSection = ({
  agents,
  models,
  providerNameById,
  onReload,
}: {
  agents: AgentDetail[];
  models: Model[];
  providerNameById: Record<string, string>;
  onReload: () => void;
}) => {
  const toast = useToast();
  const [dragOver, setDragOver] = useState(false);

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const agentId = e.dataTransfer.getData('agent-id');
    if (agentId) {
      const res = await api.assignAgentToGroupApi(agentId, null);
      if (!res.ok) toast.error(res.error ?? 'The agent could not be moved.');
      onReload();
    }
  };

  return (
    <section
      className="group"
      style={dragOver ? { outline: '2px solid var(--dojo3-focus)', outlineOffset: 6, borderRadius: 8 } : undefined}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      <div className="group__head">
        <div>
          <div className="group__title">Unassigned</div>
          <div className="group__desc">Agents in no squad. Drag one here to take it out of its squad.</div>
        </div>
        <div className="group__side">
          <span>{agents.length} agent{agents.length !== 1 ? 's' : ''}</span>
        </div>
      </div>
      {agents.length === 0 ? (
        <p className="text-tertiary" style={{ fontSize: 12, padding: '16px 2px 2px' }}>
          {dragOver ? 'Drop here to remove from squad' : 'No unassigned agents'}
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
