import { useState, useEffect, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { AgentDetail as AgentDetailType, Model } from '@dojo/shared';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';
import { AccessPanel } from '../components/AccessPanel';
import { useActiveAgent } from '../components/ActiveAgentProvider';
import { QuietTimeCard } from '../components/QuietTimeCard';
import { SoFarCard } from '../components/SoFarCard';
import { useDraft } from '../hooks/useDraft';
import { useGuardedLoad } from '../lib/load-guard';
import { saveBlobAs } from '../lib/save-file';
import { AgentModelSelect } from '../components/AgentModelOption';
import { isListedAgentModel } from '../lib/role-models';
import { PanelHead } from '../components/PanelHead';
import { resolveAgentHue } from '../lib/agent-hue';
import { RANK } from '../components/AgentCard';
import { Button, Cards, Choice, FoldCard, LoadFailed, Loading, Note, Row, SwitchRow } from '../components/ui';

// One agent's page (/agents/:id): a panel over the chat, built from the Settings card parts.

const RANK_MEANS: Record<string, string> = {
  sensei: 'Built in: it cannot be dismissed or deleted.',
  ronin: 'Stays after restarts. Ends when its job is done, or when you or the main agent end it.',
  apprentice: 'Other agents can dismiss it, and it can time out.',
};

const ConfigBody = ({ agent, onUpdated }: { agent: AgentDetailType; onUpdated: () => Promise<void> }) => {
  const toast = useToast();
  // Many agents are Sensei but only one is the main agent: claims about that one key off `primaryId`.
  const isSensei = agent.classification === 'sensei';
  const { primaryId } = useActiveAgent();
  const isThisPrimary = primaryId != null && agent.id === primaryId;

  const [models, setModels] = useState<Model[]>([]);
  const [providerNameById, setProviderNameById] = useState<Record<string, string>>({});
  // `base`: the saved prompt the typing started from, so a save never lands unseen on a newer one.
  const [promptDraft, setPromptDraft] = useDraft<{ text: string; base: string } | undefined>(`prompt:${agent.id}`, undefined);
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
  const systemPrompt = promptDraft?.text ?? loadedPrompt ?? '';
  const promptTouched = promptDraft !== undefined;

  const [editedName, setEditedName] = useState(agent.name);
  const [saving, setSaving] = useState(false);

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

  /** One setting, saved as it is changed. */
  const save = async (change: Record<string, unknown>, done: string, refused: string) => {
    setSaving(true);
    const result = await api.updateAgentConfig(agent.id, change);
    if (result.ok) { toast.success(done); await onUpdated(); } else toast.error(result.error || refused);
    setSaving(false);
  };
  const newName = editedName.trim();

  const saveSystemPrompt = async () => {
    // Never send a prompt that was not read for this agent, and never a blank the owner did not type.
    if (!promptLoad.canSave(agent.id) || loadedPrompt === null) return;
    if (!promptTouched && !systemPrompt.trim()) return;
    const sent = systemPrompt;
    const result = await api.updateAgentConfig(agent.id, { systemPrompt: sent, systemPromptBase: promptDraft?.base ?? loadedPrompt });
    if (result.ok) {
      promptLoad.adopt(sent);
      setPromptDraft((now) => (now && now.text !== sent ? { text: now.text, base: sent } : undefined));
      setPromptSaveFailed(false); toast.success('System prompt saved'); void onUpdated();
    }
    else {
      // What the owner typed stays in the editor. The saved version loads only if he asks for it.
      toast.error(result.error || 'Could not save system prompt.');
      setPromptSaveFailed(true);
    }
  };

  if (loading) return <Loading />;
  const lines = systemPrompt?.trim() ? systemPrompt.trimEnd().split('\n').length : 0;

  return (
    <>
    {/* Access is full width: one of its rows alone holds dozens of checkboxes. */}
    <div className="mb-3.5">
      <AccessPanel
        agent={agent}
        onUpdated={onUpdated}
        manifestEditable={!isSensei}
        manifestNote={isThisPrimary
          ? 'Your main agent already has full access to your files, commands and system. That is not changed here.'
          : 'A built-in agent: the Dojo sets its file, command and system settings.'}
      />
    </div>

    <Cards>
      <div className="card">
        <Row name="Name" help={isSensei ? 'This renames it across the whole Dojo.' : undefined} control={(
          <div className="flex items-center gap-2 w-3/5">
            <input aria-label="Name" value={editedName} onChange={(e) => setEditedName(e.target.value)} />
            {newName && newName !== agent.name && (
              <Button small busy={saving} onClick={() => void save({ name: newName }, 'Name updated', 'Could not update name.')}>Save</Button>
            )}
          </div>
        )} />
        <Row name="Model" control={(
          <AgentModelSelect className="max-w-[60%]" agent={agent} value={agent.modelId ?? ''} models={models} providerNameById={providerNameById} disabled={saving}
            onChange={(e) => void save({ modelId: e.target.value }, 'Model updated', 'Could not update model.')} />
        )}>
          {listsFailed && <LoadFailed what="the model list" onRetry={() => setListsTry((n) => n + 1)} />}
        </Row>
        <Row name="Rank" help={RANK_MEANS[agent.classification]} control={isSensei ? <span className="badge">{RANK.sensei}</span> : (
          <Choice label="Rank" value={agent.classification} options={[{ v: 'apprentice', l: RANK.apprentice }, { v: 'ronin', l: RANK.ronin }]}
            onChange={(v) => { if (v !== agent.classification) void save({ classification: v }, 'Rank updated', 'Could not update the rank.'); }} />
        )} />
        {/* The main agent always dreams, so it has no such switch. */}
        {!isThisPrimary && (
          <SwitchRow name="Keep out of the Vault" help="The Dreamer learns nothing from this agent's chats. Its own history stays." on={agent.dreamerIgnore === true} disabled={saving}
            onChange={(on) => void save({ dreamerIgnore: on }, on ? 'Kept out of the Vault' : 'Back in the Vault', 'Could not update memory setting.')} />
        )}
      </div>

      <QuietTimeCard agent={agent} onUpdated={onUpdated} />
      <SoFarCard agent={agent} />

      <FoldCard
        name="System prompt"
        needs={promptLoad.status === 'failed' ? (
          <LoadFailed what="this agent’s prompt, so it can’t be edited right now. The saved prompt has not been changed" onRetry={promptLoad.reload} />
        ) : promptSaveFailed && (
          <Note kind="error">
            Your prompt was not saved.{' '}
            <Button small onClick={() => { setPromptSaveFailed(false); setPromptDraft(undefined); promptLoad.reload(); }}>Load the saved version</Button>
          </Note>
        )}
        closed={promptLoad.status === 'ready' && <p className="t-desc">{lines === 0 ? 'Empty' : `${lines} line${lines === 1 ? '' : 's'}`}</p>}
      >
        <div data-unsaved={promptTouched && systemPrompt !== loadedPrompt}>
          <div className="t-desc mb-3.5">
            {isThisPrimary
              ? "Your main agent's soul. Saving rewrites SOUL.md."
              : isSensei
                ? "This agent's soul. Saving rewrites the file it reads. An update puts the Dojo's own text back."
                : 'How this agent behaves.'}
          </div>
          {promptLoad.status === 'loading' ? <Loading /> : promptLoad.status === 'ready' && (
            <>
              <textarea
                aria-label="System prompt"
                className="min-h-[240px]"
                value={systemPrompt}
                onChange={(e) => {
                  const text = e.target.value;
                  const base = promptDraft?.base ?? loadedPrompt ?? '';
                  setPromptDraft(text === base ? undefined : { text, base });
                }}
                spellCheck={false}
              />
              <div className="flex justify-end gap-2 mt-2.5">
                <Button small onClick={saveSystemPrompt}>Save prompt</Button>
              </div>
              {primaryId != null && (
                <p className="t-desc mt-2.5">
                  {isThisPrimary
                    ? 'Only your main agent reads this, except the Rules section, which helpers follow too. Built-in agents do not.'
                    : isSensei
                      ? 'Only this agent reads this. Your main agent’s Rules do not reach it.'
                      : 'Only this agent reads this. It also follows the Rules section of your main agent’s instructions.'}
                </p>
              )}
            </>
          )}
        </div>
      </FoldCard>

    </Cards>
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
    <div className="settings-rail">
      <PanelHead title={agent?.name ?? 'Agent'} meta={agent && RANK[agent.classification]} back={{ to: '/agents', label: 'Agents' }}>
        {agent && <Button onClick={exportChat}>Export conversation</Button>}
        {agent && agent.status !== 'terminated' && <Button kind="main" onClick={() => { selectAgent({ id: agent.id, name: agent.name, hue: agent.id === primaryId ? undefined : resolveAgentHue(agent) }); navigate('/'); }}>Chat</Button>}
      </PanelHead>

      {loading && <Loading />}
      {!loading && error && <LoadFailed what="this agent" error={error} onRetry={() => void loadAgent()} />}
      {!loading && !error && !agent && <p className="empty">Agent not found.</p>}
      {!loading && agent && (
        <ConfigBody agent={agent} onUpdated={loadAgent} />
      )}
    </div>
  );
};
