import { useState, useEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { AgentDetail, Model } from '@dojo/shared';
import { DEFAULT_SUBAGENT_PERMISSIONS } from '@dojo/shared';
import type { WsEvent, AgentStatusEvent, AgentTerminatedEvent } from '@dojo/shared';
import * as api from '../lib/api';
import { formatDateShort } from '../lib/dates';
import { useWebSocket } from '../hooks/useWebSocket';
import { useToast } from '../hooks/useToast';
import { formatUptime, messagesSaid } from '../components/AgentCard';
import { GroupCard } from '../components/GroupCard';
import { PermissionsEditor } from '../components/PermissionsEditor';
import { createAgentAccess, readLegacyAccess } from '../lib/manifest-edits';
import { TechniqueSelector } from '../components/TechniqueSelector';
import { PanelHead } from '../components/PanelHead';
import { AgentModelSelect } from '../components/AgentModelOption';
import { isListedAgentModel, isPickableAgentModel } from '../lib/role-models';
import { Button, Choice, Dialog, Field, Icon, LoadFailed, Loading, Menu, Note, Question, Row, Select } from '../components/ui';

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
  const [modelId, setModelId] = useState(models.find(isPickableAgentModel)?.id ?? '');
  const [timeout, setTimeout_] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [classification, setClassification] = useState<'apprentice' | 'ronin'>('apprentice');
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
    <Dialog title="Recruit agent" size="wide" locked={saving} closeOnBackdrop={false} onClose={onClose}>
        <div className="space-y-4">
          <Field label="Name">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Agent name" />
          </Field>

          <Field label="System prompt">
            <textarea
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder="Instructions for the agent..."
              className="min-h-[120px]"
            />
          </Field>

          <div className="flex flex-wrap gap-4">
            <Field label="Model" className="flex-1 min-w-0">
              <AgentModelSelect value={modelId} onChange={(e) => setModelId(e.target.value)} models={models} providerNameById={providerNameById}>
                <option value="">No model selected</option>
              </AgentModelSelect>
            </Field>
            <Field label="Time limit (seconds)" className="w-40">
              <input value={timeout} onChange={(e) => setTimeout_(e.target.value)} placeholder="None" type="number" min="0" />
            </Field>
          </div>

          <div>
            <span className="t-field block mb-1.5">Rank</span>
            <Choice label="Rank" value={classification} onChange={setClassification} options={[{ v: 'apprentice', l: 'Apprentice' }, { v: 'ronin', l: 'Ronin' }]} />
            <p className="t-desc mt-1.5">{classification === 'apprentice' ? 'Dismisses itself, and can time out.' : 'Stays after restarts. Only you can dismiss it.'}</p>
          </div>

          {availableGroups.length > 0 && (
            <Field label="Squad">
              <Select value={selectedGroupId} onChange={(e) => setSelectedGroupId(e.target.value)}>
                <option value="">No squad</option>
                {availableGroups.filter(g => g.id !== 'system-group').map((g) => (
                  <option key={g.id} value={g.id}>{g.name}</option>
                ))}
              </Select>
            </Field>
          )}

          <details>
            <summary className="t-field">Permissions (careful defaults)</summary>
            <PermissionsEditor state={access} onChange={setAccess} />
          </details>

          <div>
            <span className="t-field block mb-1.5">Always in its head (techniques)</span>
            <TechniqueSelector selected={equippedTechniques} onChange={setEquippedTechniques} />
          </div>
        </div>

        <div className="flex gap-3 justify-end mt-6">
          <Button kind="word" onClick={onClose}>Cancel</Button>
          <Button kind="main" busy={saving} onClick={handleCreate} disabled={saving || !name.trim() || !systemPrompt.trim()}>Recruit agent</Button>
        </div>
    </Dialog>
  );
};

/** An ended agent: a line of its history; opened, its page, its model, and deleting it for good. */
const EndedAgentRow = ({ agent, onReload }: { agent: AgentDetail; onReload: () => void }) => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const purge = async () => {
    const res = await api.purgeAgent(agent.id);
    if (res.ok) { onReload(); setAsking(false); }
    setError(res.ok ? null : res.error);
  };

  const facts = ['Ended', agent.uptime > 0 && formatUptime(agent.uptime), messagesSaid(agent.messageCount), formatDateShort(agent.updatedAt)];
  return (
    <Row name={agent.name} help={facts.filter(Boolean).join(' · ')} open={open} onToggle={() => setOpen(!open)}>
      <div className="flex flex-wrap items-center gap-1">
        <span className="t-desc mr-auto">{agent.modelId === 'auto' ? 'Auto (Smart Router)' : agent.model?.name ?? 'No model selected'}</span>
        <Button kind="word" small onClick={() => navigate(`/agents/${agent.id}`)}>View</Button>
        {agent.classification !== 'sensei' && <Button kind="danger" small onClick={() => setAsking(true)}>Delete</Button>}
        {asking && (
          <Question ask={`Delete ${agent.name} for good?`} yes="Yes, delete" onYes={() => void purge()} onCancel={() => { setAsking(false); setError(null); }}>
            {error && <Note kind="error">{error}</Note>}
          </Question>
        )}
      </div>
    </Row>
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
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [ollamaWarnings, setOllamaWarnings] = useState<api.OllamaLockWarning[]>([]);
  const [openAgentId, setOpenAgentId] = useState<string | null>(null);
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

  if (loading) return <Loading />;

  if (error && agents.length === 0) return <><PanelHead title="Agents" /><LoadFailed what="your agents" error={error} onRetry={() => void loadAgents()} /></>;

  // The Dojo's own squad first, then the owner's, then the agents in none.
  const squads = [...groups.filter((g) => g.id === 'system-group'), ...groups.filter((g) => g.id !== 'system-group'), null];
  const membersOf = (group: api.AgentGroup | null) => activeAgents.filter((a) => (group ? a.groupId === group.id : !a.groupId));
  const most = Math.max(...squads.map((group) => membersOf(group).length));

  return (
    <>
      <PanelHead title="Agents">
        <Menu label="More" items={[
          { label: 'Agent threads', onPick: () => navigate('/interagent') },
          { label: 'Form squad', onPick: () => setShowCreateGroup(true) },
        ]} />
        <Button kind="main" onClick={() => setShowCreate(true)}><Icon name="plus" small /> Recruit</Button>
      </PanelHead>

      {error && <Note kind="warn" className="mb-3">Could not refresh the agent list: {error}</Note>}

      {/* One line per machine with more local models in use than it can hold */}
      {ollamaWarnings.map((w) => (
        <Note kind="warn" key={w.providerId} className="mb-3">
          <details>
            <summary>{w.count} local models share {w.providerName}, {w.maxConcurrentModels} at a time. Some agents may wait.</summary>
            <p className="mt-1 max-w-4xl">
              In use there: {w.models.join(', ')}. To avoid waiting, give those agents one model, move some elsewhere,
              or <Link to="/settings?tab=platform" className="link">raise the limit</Link> if that machine has enough memory.
            </p>
          </details>
        </Note>
      ))}

      {squads.map((group) => (
        <GroupCard
          key={group?.id ?? 'none'}
          group={group}
          agents={membersOf(group)}
          most={most}
          models={models}
          providerNameById={providerNameById}
          openAgentId={openAgentId}
          onOpenAgent={setOpenAgentId}
          onReload={loadAgents}
        />
      ))}

      {terminatedAgents.length > 0 && (
        <details className="squad">
          <summary className="t-label squad__name">History {terminatedAgents.length}</summary>
          <div className="card mt-3">
            {visibleTerminated.map((agent) => <EndedAgentRow key={agent.id} agent={agent} onReload={loadAgents} />)}
            <div className="flex flex-wrap gap-1 pt-3 -ml-2 border-t border-hair">
              {!showAllHistory && terminatedAgents.length > visibleTerminated.length && (
                <Button kind="word" small onClick={() => setShowAllHistory(true)}>Show all {terminatedAgents.length} ended agents</Button>
              )}
              <Button kind="word" small onClick={() => void handleClearHistory()}>Clear older than 7 days</Button>
            </div>
          </div>
        </details>
      )}

      {showCreateGroup && <CreateGroupModal onClose={() => setShowCreateGroup(false)} onCreated={loadAgents} />}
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
    <Dialog title="Form squad" size="wide" locked={saving} closeOnBackdrop={false} onClose={onClose}>
        <p className="t-desc mt-1.5 mb-4">A squad gathers agents around a shared purpose. Each of them is told its description.</p>

        {error && <Note kind="error" className="mb-3">{error}</Note>}

        <div className="space-y-4">
          <Field label="Squad name">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g., Research Team" autoFocus />
          </Field>
          <Field label="Description">
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What this squad does..." />
          </Field>
        </div>

        <div className="flex gap-3 justify-end mt-6">
          <Button kind="word" onClick={onClose}>Cancel</Button>
          <Button kind="main" busy={saving} onClick={handleCreate} disabled={saving || !name.trim()}>Form squad</Button>
        </div>
    </Dialog>
  );
};
