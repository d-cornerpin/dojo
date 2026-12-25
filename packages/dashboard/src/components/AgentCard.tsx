import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AgentDetail, Model } from '@dojo/shared';
import * as api from '../lib/api';
import { useEscape } from '../lib/escape';
import { stopAffordance } from '../lib/stop-affordance';
import { resolveAgentHue } from '../lib/agent-hue';
import { prefersReducedMotion } from '../lib/theme';
import { useToast } from '../hooks/useToast';
import { useNowDoing } from '../hooks/useNowDoing';
import { useActiveAgent } from './ActiveAgentProvider';
import { AgentAvatar } from './AgentAvatar';
import { AgentModelSelect } from './AgentModelOption';
import { Button, Icon, Question } from './ui';

interface AgentCardProps {
  agent: AgentDetail;
  models: Model[];
  providerNameById: Record<string, string>;
  /** Reads the agents again; settles when they are here. */
  onModelChanged: () => Promise<void>;
  /** One card of the page is open at a time, so the page knows which. */
  open: boolean;
  onToggle: () => void;
  /** Stagger index for the card-entry animation (sets --ci). */
  index?: number;
}

const ROLE_SETTINGS = {
  primary_agent_id: 'Dojo Master · Main Agent',
  pm_agent_id: 'Dojo Project Manager · Task Agent',
  trainer_agent_id: 'Dojo Trainer · Technique Agent',
  healer_agent_id: 'Dojo Healer · Health Agent',
  dreamer_agent_id: 'Dojo Dreamer · Memory Agent',
};

let rolesById: Record<string, string> | null = null;
async function senseiRoles(): Promise<Record<string, string>> {
  if (rolesById) return rolesById;
  const found = await Promise.all(Object.entries(ROLE_SETTINGS).map(async ([key, role]) => {
    const r = await api.getSetting(key);
    return r.ok && r.data.value ? [[r.data.value, role]] : [];
  }));
  rolesById = Object.fromEntries(found.flat()) as Record<string, string>;
  return rolesById;
}

export const RANK: Record<string, string> = { sensei: 'Sensei', ronin: 'Ronin', apprentice: 'Apprentice' };

/** What a status is called, and the dot on the agent's picture that stands for it. */
const STATE: Record<string, { word: string; dot: string }> = {
  idle: { word: 'Ready', dot: '' },
  working: { word: 'Working', dot: 'dot--busy' },
  paused: { word: 'Paused', dot: 'dot--off' },
  error: { word: 'Not responding', dot: 'dot--error' },
};

/** Agents are moved by dragging, which a phone has no room for. */
export const canDrag = () => window.innerWidth >= 768;

export const formatUptime = (seconds: number): string => {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  return `${Math.floor(seconds / 86400)}d ${Math.floor((seconds % 86400) / 3600)}h`;
};

export const messagesSaid = (count: number): string => `${count.toLocaleString()} ${count === 1 ? 'message' : 'messages'}`;

/** Closed: who it is, what it does now or its model, and the two things done most: stop it, talk to it.
 *  A click opens it in place, with everything else. */
export const AgentCard = ({ agent, models, providerNameById, onModelChanged, open, onToggle, index = 0 }: AgentCardProps) => {
  const navigate = useNavigate();
  const toast = useToast();
  const nowDoing = useNowDoing(agent.id);
  const { selectAgent, primaryId } = useActiveAgent();
  // A picked colour shows at once; the agent itself is only read again on a reload.
  const [pickedHue, setPickedHue] = useState<number | null>(null);
  const [role, setRole] = useState<string>();
  useEscape(open, onToggle);
  // Opened low on the page, the card comes up from under the message box.
  const card = useRef<HTMLElement>(null);
  useEffect(() => { if (open) card.current?.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' }); }, [open]);

  useEffect(() => {
    if (open && agent.classification === 'sensei') void senseiRoles().then((roles) => setRole(roles[agent.id]));
  }, [open, agent.id, agent.classification]);

  const isPrimary = primaryId != null && agent.id === primaryId;
  const hue = pickedHue ?? resolveAgentHue(agent);
  const state = STATE[agent.status] ?? STATE.idle;
  const modelName = agent.modelId === 'auto' ? 'Auto (Smart Router)' : agent.model?.name ?? 'No model selected';
  const movable = !open && agent.classification !== 'sensei' && canDrag();
  // Offered by what is running, not by the status: a background job outlives its turn.
  const stop = stopAffordance(agent);
  const now = { working: nowDoing, paused: agent.parkedCause ?? state.word, error: state.word }[agent.status as string] ?? null;
  const rank = [RANK[agent.classification] ?? RANK.apprentice, role].filter(Boolean).join(' · ');
  const line = open ? rank : agent.status === 'paused' ? modelName : now ?? modelName;

  const openChat = () => { selectAgent({ id: agent.id, name: agent.name, hue: isPrimary ? undefined : hue }); navigate('/'); };
  const stopIt = async () => {
    const r = await api.stopAgent(agent.id);
    if (r.ok) toast.info(r.data.said); else toast.error(r.error ?? 'The stop did not go through.');
    void onModelChanged();
  };

  return (
    <article
      ref={card}
      className={`card agent-card ${open ? 'card--open' : ''}`}
      data-open={open}
      data-off={agent.status === 'paused'}
      style={{ '--h': isPrimary ? 'var(--hue)' : hue, '--ci': `${index * 35}ms` } as CSSProperties}
      onClick={onToggle}
      draggable={movable}
      onDragStart={(e) => { e.dataTransfer.setData('agent-id', agent.id); e.dataTransfer.effectAllowed = 'move'; }}
    >
      <header className="agent-card__head">
        <div className="agent-card__picture">
          <AgentAvatar agent={agent} hue={hue} onHue={setPickedHue} hasOwnHue={!isPrimary} canPick={open} />
          <i className={`dot ${state.dot}`} role="img" aria-label={state.word} data-tip={state.word} />
        </div>
        <div className="flex-1 min-w-0">
          <button type="button" className="agent-card__name" aria-expanded={open} data-tip={agent.name}>{agent.name}</button>
          <p className={`agent-card__line ${!open && agent.status === 'error' ? 'text-error-ink' : 'text-ink-3'}`} data-tip={line}>{line}</p>
        </div>
        {!open && (
          <div className="flex" onClick={(e) => e.stopPropagation()}>
            {stop.show && <Button kind="icon" small tip={stop.label} aria-label={`${stop.label} ${agent.name}`} onClick={() => void stopIt()}><Icon name="stop" small /></Button>}
            <Button kind="icon" small tip="Chat" aria-label={`Chat with ${agent.name}`} onClick={openChat}><Icon name="chat" /></Button>
          </div>
        )}
      </header>

      {open && (
        <div className="agent-card__more" onClick={(e) => e.stopPropagation()}>
          {(now ?? stop.why) && <p className={`t-body ${agent.status === 'error' ? 'text-error-ink' : ''}`}>{now ?? stop.why}</p>}
          <ModelPick agent={agent} models={models} providerNameById={providerNameById} onChanged={onModelChanged} />
          <p className="t-desc">Up {formatUptime(agent.uptime)} · {messagesSaid(agent.messageCount)}</p>
          <div className="flex flex-wrap items-center gap-1">
            <Button kind="main" small onClick={openChat}>Chat</Button>
            <Button kind="word" small onClick={() => navigate(`/agents/${agent.id}`)}>Settings</Button>
            <span className="flex-1" />
            {stop.show && <Button kind="word" small tip={stop.why} onClick={() => void stopIt()}>{stop.label}</Button>}
            {agent.classification !== 'sensei' && <DismissAgent agent={agent} onDismissed={onModelChanged} />}
          </div>
        </div>
      )}
    </article>
  );
};

const ModelPick = ({ agent, models, providerNameById, onChanged }: {
  agent: AgentDetail; models: Model[]; providerNameById: Record<string, string>; onChanged: () => Promise<void>;
}) => {
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const change = async (modelId: string) => {
    setSaving(true);
    const result = await api.setAgentModel(agent.id, modelId);
    if (result.ok) await onChanged(); else toast.error(result.error ?? 'The model could not be changed.');
    setSaving(false);
  };
  return <AgentModelSelect agent={agent} value={agent.modelId ?? ''} models={models} providerNameById={providerNameById} disabled={saving} onChange={(e) => void change(e.target.value)} />;
};

const takeFocus = (el: HTMLElement | null) => el?.focus();

/** The word, then the question under it. The keyboard's focus goes into the question, and back when it is taken back. */
const DismissAgent = ({ agent, onDismissed }: { agent: AgentDetail; onDismissed: () => Promise<void> }) => {
  const toast = useToast();
  const [asking, setAsking] = useState<boolean>();
  const dismiss = async () => {
    const r = await api.terminateAgent(agent.id);
    if (r.ok) void onDismissed(); else toast.error(r.error ?? 'The agent could not be dismissed.');
    setAsking(false);
  };
  if (!asking) return <Button kind="danger" small autoFocus={asking === false} onClick={() => setAsking(true)}>Dismiss</Button>;
  return <Question ask={<span ref={takeFocus} tabIndex={-1}>Dismiss {agent.name}?</span>} yes="Yes, dismiss" onYes={() => void dismiss()} onCancel={() => setAsking(false)} />;
};
