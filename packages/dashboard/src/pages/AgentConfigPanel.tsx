import { useState, useEffect, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { AgentDetail as AgentDetailType, Model } from '@dojo/shared';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';
import { AccessPanel } from '../components/AccessPanel';
import { useActiveAgent } from '../components/ActiveAgentProvider';
import { QuietTimeCard } from '../components/QuietTimeCard';
import { SoFarCard } from '../components/SoFarCard';
import { useGuardedLoad } from '../lib/load-guard';
import { saveBlobAs } from '../lib/save-file';
import { AgentModelOption, modelLabel } from '../components/AgentModelOption';
import { isListedAgentModel } from '../lib/role-models';
import { PanelHead } from '../components/PanelHead';
import { resolveAgentHue } from '../lib/agent-hue';

// One agent's page (/agents/:id): a panel over the chat, built from the Settings card parts.

// .finput is one line tall; the prompt editor grows.
const TEXTAREA_STYLE: React.CSSProperties = {
  height: 'auto',
  minHeight: 240,
  lineHeight: 1.55,
  padding: '10px 12px',
  resize: 'vertical',
  fontFamily: 'var(--dojo3-font-mono)',
};

const CLASSIFICATION_LABELS: Record<string, string> = {
  sensei: 'Sensei',
  ronin: 'Ronin',
  apprentice: 'Apprentice',
};

// Whether the manifest is editable is decided here (built-in agents: no), so AccessPanel never reads a rank.

// The Dreamer-ignore switch: on, the vault never archives this agent's conversations.
const MemoryCard = ({ agent, onUpdated }: { agent: AgentDetailType; onUpdated: () => void }) => {
  const [enabled, setEnabled] = useState(agent.dreamerIgnore === true);
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  useEffect(() => { setEnabled(agent.dreamerIgnore === true); }, [agent.dreamerIgnore]);

  const toggle = async () => {
    if (saving) return;
    const next = !enabled;
    setSaving(true);
    setEnabled(next);
    const result = await api.updateAgentConfig(agent.id, { dreamerIgnore: next });
    setSaving(false);
    if (result.ok) {
      toast.success(next ? 'Kept out of the Vault' : 'Back in the Vault');
      onUpdated();
    } else {
      setEnabled(!next);
      toast.error(result.error || 'Could not update memory setting.');
    }
  };

  return (
    <div className="tile">
      <div className="scard__title">Memory</div>
      <div className="scard__desc">
        On: the Dreamer learns nothing from this agent's chats. Its own history stays.
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}>
        <span className="flabel" style={{ marginBottom: 0 }}>Keep out of the Vault</span>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Keep out of the Vault"
          onClick={toggle}
          disabled={saving}
          className={`switch ${enabled ? 'is-on' : ''}`}
        />
      </div>
    </div>
  );
};

const ConfigBody = ({ agent, onUpdated }: { agent: AgentDetailType; onUpdated: () => void }) => {
  const toast = useToast();
  // Many agents are Sensei but only one is the main agent: claims about that one key off `primaryId`.
  const isSensei = agent.classification === 'sensei';
  const { primaryId } = useActiveAgent();
  const isThisPrimary = primaryId != null && agent.id === primaryId;

  const [models, setModels] = useState<Model[]>([]);
  const [providerNameById, setProviderNameById] = useState<Record<string, string>>({});
  const [systemPrompt, setSystemPrompt] = useState('');
  const [promptTouched, setPromptTouched] = useState(false);
  const [promptSaveFailed, setPromptSaveFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [listsFailed, setListsFailed] = useState(false);
  const [listsTry, setListsTry] = useState(0);
  // The prompt is saved whole (for the primary agent it is SOUL.md): it may only be saved on top of a
  // prompt that was successfully read for THIS agent (lib/load-guard.ts).
  const promptLoad = useGuardedLoad<string>(agent.id, async (id) => {
    const r = await api.getAgentSystemPrompt(id);
    return r.ok ? { ok: true as const, data: r.data.content } : r;
  });
  const loadedPrompt = promptLoad.loadedKey === agent.id ? promptLoad.data : null;
  useEffect(() => {
    if (loadedPrompt !== null) { setSystemPrompt(loadedPrompt); setPromptTouched(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promptLoad.settled]);   // each settled read replaces the draft (a save that fails never triggers one)

  const [editedName, setEditedName] = useState(agent.name);
  const [selectedModelId, setSelectedModelId] = useState(
    agent.modelId === 'auto' ? 'auto' : (agent.modelId ?? ''),
  );

  useEffect(() => {
    const load = async () => {
      const [modelsResult, providersResult] = await Promise.all([
        api.getModels(),
        api.getProviders(),
      ]);
      if (modelsResult.ok) setModels(modelsResult.data.filter(isListedAgentModel));
      if (providersResult.ok) {
        const map: Record<string, string> = {};
        for (const p of providersResult.data) map[p.id] = p.name;
        setProviderNameById(map);
      }
      setListsFailed(!modelsResult.ok || !providersResult.ok);
      setLoading(false);
    };
    load();
  }, [agent.id, listsTry]);

  const saveName = async () => {
    const trimmed = editedName.trim();
    if (!trimmed || trimmed === agent.name) return;
    const result = await api.updateAgentConfig(agent.id, { name: trimmed } as Record<string, unknown>);
    if (result.ok) {
      toast.success('Name updated');
      onUpdated();
    } else {
      toast.error(result.error || 'Could not update name.');
    }
  };

  const saveModel = async () => {
    if (!selectedModelId) return;
    const result = await api.updateAgentConfig(agent.id, { modelId: selectedModelId });
    if (result.ok) { toast.success('Model updated'); onUpdated(); }
    else { toast.error(result.error || 'Could not update model.'); }
  };

  const saveClassification = async (value: string) => {
    const result = await api.updateAgentConfig(agent.id, { classification: value } as Record<string, unknown>);
    if (result.ok) { toast.success('Rank updated'); onUpdated(); }
    else { toast.error(result.error || 'Could not update the rank.'); }
  };

  const saveSystemPrompt = async () => {
    // Never send a prompt that was not read for this agent, and never a blank the owner did not type.
    if (!promptLoad.canSave(agent.id) || loadedPrompt === null) return;
    if (!promptTouched && !systemPrompt.trim()) return;
    const result = await api.updateAgentConfig(agent.id, { systemPrompt, systemPromptBase: loadedPrompt });
    if (result.ok) { promptLoad.adopt(systemPrompt); setPromptSaveFailed(false); toast.success('System prompt saved'); onUpdated(); }
    else {
      // What the owner typed stays in the editor. The saved version loads only if he asks for it.
      toast.error(result.error || 'Could not save system prompt.');
      setPromptSaveFailed(true);
    }
  };

  if (loading) {
    return <div className="stub"><p className="stub__line">Loading...</p></div>;
  }

  const modelDirty = selectedModelId !== (agent.modelId === 'auto' ? 'auto' : (agent.modelId ?? ''));

  return (
    <>
    {/* Access is full width: one of its rows alone holds dozens of checkboxes. */}
    <div style={{ maxWidth: '56rem', marginBottom: 14 }}>
      <AccessPanel
        agent={agent}
        onUpdated={onUpdated}
        manifestEditable={!isSensei}
        manifestNote={isThisPrimary
          ? 'Your main agent already has full access to your files, commands and system. That is not changed here.'
          : 'A built-in agent: the dojo sets its file, command and system settings.'}
      />
    </div>

    <div className="scards">
      {/* Name */}
      <div className="tile">
        <div className="scard__title">Name</div>
        <div className="srow">
          <input
            className="finput"
            aria-label="Name"
            style={{ flex: 1, width: 'auto', minWidth: 0 }}
            value={editedName}
            onChange={(e) => setEditedName(e.target.value)}
          />
          <button
            type="button"
            onClick={saveName}
            disabled={!editedName.trim() || editedName.trim() === agent.name}
            className="btn btn--sm"
          >
            Save
          </button>
        </div>
        {isSensei && (
          <div className="fhelp">This renames it across the whole dojo.</div>
        )}
      </div>

      {/* Model */}
      <div className="tile">
        <div className="scard__title">Model</div>
        <div className="scard__desc">
          Current:{' '}
          {agent.modelId === 'auto' ? 'Auto (Smart Router)' : (agent.model?.name || 'None')}
        </div>
        {listsFailed && (
          <div className="fhelp">
            Could not load the model list.{' '}
            <button type="button" className="btn btn--sm" onClick={() => setListsTry((n) => n + 1)}>Retry</button>
          </div>
        )}
        <div className="srow">
          <select
            className="finput field--select"
            aria-label="Model"
            // minWidth 0 lets a long model name shrink instead of pushing Save out of the card.
            style={{ flex: 1, width: 'auto', minWidth: 0 }}
            value={selectedModelId}
            onChange={(e) => setSelectedModelId(e.target.value)}
          >
            <option value="">No model selected</option>
            <option value="auto">Auto (Smart Router)</option>
            {models.map((m) => <AgentModelOption key={m.id} model={m} helper={agent.isHelper} label={modelLabel(m, providerNameById)} />)}
          </select>
          <button
            type="button"
            onClick={saveModel}
            disabled={!modelDirty || !selectedModelId}
            className="btn btn--sm"
          >
            Save
          </button>
        </div>
      </div>

      {/* Rank */}
      <div className="tile">
        <div className="scard__title">Rank</div>
        {isSensei ? (
          <>
            <div className="scard__desc">Built in: it cannot be dismissed or deleted.</div>
            <span className="pill pill--draft"><i className="dot" />Sensei (locked)</span>
          </>
        ) : (
          <>
            <div className="scard__desc">
              {agent.classification === 'ronin'
                ? 'Stays after restarts. Only you can dismiss it.'
                : 'Other agents can dismiss it, and it can time out.'}
            </div>
            <select
              className="finput field--select"
              aria-label="Rank"
              value={agent.classification}
              onChange={(e) => saveClassification(e.target.value)}
            >
              <option value="apprentice">{CLASSIFICATION_LABELS.apprentice}</option>
              <option value="ronin">{CLASSIFICATION_LABELS.ronin}</option>
            </select>
          </>
        )}
      </div>

      {/* System Prompt */}
      <div className="tile">
        <div className="scard__title">System prompt</div>
        <div className="scard__desc">
          {isThisPrimary
            ? "Your main agent's soul. Saving rewrites SOUL.md."
            : isSensei
              ? "This agent's soul. Saving rewrites the file it reads."
              : 'How this agent behaves.'}
        </div>
        {promptLoad.status === 'failed' ? (
          <>
            <div className="fhelp">Could not load this agent’s prompt, so it can’t be edited right now. The saved prompt has not been changed.</div>
            <div className="srow" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
              <button type="button" onClick={promptLoad.reload} className="btn btn--sm">Retry</button>
            </div>
          </>
        ) : promptLoad.status === 'loading' ? (
          <div className="fhelp">Loading the prompt...</div>
        ) : (
          <>
            <textarea
              className="finput"
              aria-label="System prompt"
              style={TEXTAREA_STYLE}
              value={systemPrompt}
              onChange={(e) => { setSystemPrompt(e.target.value); setPromptTouched(true); }}
              rows={12}
              spellCheck={false}
            />
            <div className="srow" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
              {promptSaveFailed && (
                <button type="button" onClick={() => { setPromptSaveFailed(false); promptLoad.reload(); }} className="btn btn--sm">
                  Load the saved version
                </button>
              )}
              <button type="button" onClick={saveSystemPrompt} className="btn btn--sm">
                Save prompt
              </button>
            </div>
          </>
        )}
      </div>

      {/* The main agent always dreams, so it has no such switch. */}
      {!isThisPrimary && <MemoryCard agent={agent} onUpdated={onUpdated} />}
      <QuietTimeCard agent={agent} onUpdated={onUpdated} />
      <SoFarCard agent={agent} />
    </div>
    </>
  );
};

// Keyed by id: the route reuses one element for every agent, so each agent gets a fresh panel
// and a late answer for the agent you left lands in a panel that is gone.
export const AgentConfigPanel = () => {
  const { id } = useParams<{ id: string }>();
  return <AgentConfigFor key={id} id={id} />;
};

const AgentConfigFor = ({ id }: { id: string | undefined }) => {
  const [agent, setAgent] = useState<AgentDetailType | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const navigate = useNavigate();
  const { selectAgent, primaryId } = useActiveAgent();

  const loadAgent = useCallback(async () => {
    if (!id) return;
    const result = await api.getAgent(id);
    if (result.ok) {
      setAgent(result.data);
      setError(null);
    } else {
      setError(result.error);
    }
    setLoading(false);
  }, [id]);

  useEffect(() => {
    loadAgent();
  }, [loadAgent]);

  const exportChat = async () => {
    if (!agent) return;
    const result = await api.exportConversation(agent.id);
    if (result.ok) saveBlobAs(result.blob, result.filename);
    else toast.error(result.error);
  };

  return (
    <>
      <PanelHead title={agent?.name ?? 'Agent'} meta={agent && CLASSIFICATION_LABELS[agent.classification]} back={{ to: '/agents', label: 'Agents' }}>
        {agent && <button type="button" className="btn btn--sm" onClick={exportChat}>Export conversation</button>}
        {agent && agent.status !== 'terminated' && <button type="button" className="btn btn--sm btn--primary" onClick={() => { selectAgent({ id: agent.id, name: agent.name, hue: agent.id === primaryId ? undefined : resolveAgentHue(agent, false) }); navigate('/'); }}>Chat</button>}
      </PanelHead>

      {loading && (
        <div className="stub"><p className="stub__line">Loading...</p></div>
      )}

      {!loading && (error || !agent) && (
        <div className="stub">
          <p className="stub__line">{error ? `Could not load this agent: ${error}` : 'Agent not found.'}</p>
          {error && <button type="button" className="btn btn--sm" onClick={() => void loadAgent()}>Retry</button>}
        </div>
      )}

      {!loading && agent && (
        <ConfigBody agent={agent} onUpdated={loadAgent} />
      )}
    </>
  );
};
