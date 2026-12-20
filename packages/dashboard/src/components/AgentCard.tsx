import { useNavigate } from 'react-router-dom';
import { useState, useEffect, type CSSProperties } from 'react';
import type { AgentDetail, Model } from '@dojo/shared';
import * as api from '../lib/api';
import { stopAffordance } from '../lib/stop-affordance';
import { useToast } from '../hooks/useToast';
import { useNowDoing } from '../hooks/useNowDoing';
import { useActiveAgent } from './ActiveAgentProvider';
import { resolveAgentHue, ORB_PALETTE, CHAMPAGNE_HUE } from '../lib/agent-hue';
import { AgentModelOption } from './AgentModelOption';

interface AgentCardProps {
  agent: AgentDetail;
  models: Model[];
  providerNameById: Record<string, string>;
  onModelChanged: () => void;
  /** Stagger index for the card-entry animation (sets --ci). */
  index?: number;
}

// The six faces an agent's card may show; anything else stored as config.face falls back to the letter.
const FACES = ['🙂', '😌', '😄', '😉', '🧐', '😴'] as const;

function chosenFace(config: Record<string, unknown> | undefined | null): string | null {
  const v = config?.face;
  return typeof v === 'string' && (FACES as readonly string[]).includes(v) ? v : null;
}

// Cached sensei role lookup
let _senseiRoles: Record<string, string> | null = null;
async function getSenseiRoles(): Promise<Record<string, string>> {
  if (_senseiRoles) return _senseiRoles;
  const [primary, pm, trainer, healer, dreamer] = await Promise.all([
    api.getSetting('primary_agent_id'),
    api.getSetting('pm_agent_id'),
    api.getSetting('trainer_agent_id'),
    api.getSetting('healer_agent_id'),
    api.getSetting('dreamer_agent_id'),
  ]);
  _senseiRoles = {};
  if (primary.ok && primary.data.value) _senseiRoles[primary.data.value] = 'Dojo Master · Main Agent';
  if (pm.ok && pm.data.value) _senseiRoles[pm.data.value] = 'Dojo Planner · Task Agent';
  if (trainer.ok && trainer.data.value) _senseiRoles[trainer.data.value] = 'Dojo Trainer · Technique Agent';
  if (healer.ok && healer.data.value) _senseiRoles[healer.data.value] = 'Dojo Healer · Health Agent';
  if (dreamer.ok && dreamer.data.value) _senseiRoles[dreamer.data.value] = 'Dojo Dreamer · Memory Agent';
  return _senseiRoles;
}

// Classification -> badge style + label. Apprentice reuses the ronin style.
const classificationBadge: Record<string, { cls: string; label: string }> = {
  sensei: { cls: 'badge--sensei', label: 'Sensei' },
  ronin: { cls: 'badge--ronin', label: 'Ronin' },
  apprentice: { cls: 'badge--ronin', label: 'Apprentice' },
};

// The avatar tint (--h) now comes from the shared resolver (lib/agent-hue), so
// the box and the orb always use the same hue. A small popover on the avatar
// lets the owner pick a colour (non-primary agents) and a face (any agent).

// Popover under an avatar: the ten hue swatches (non-primary only), a Letter swatch, then the six faces.
const AvatarPicker = ({ current, face, letter, showHues, onPickHue, onPickFace, onClose }: {
  current: number; face: string | null; letter: string; showHues: boolean;
  onPickHue: (hue: number) => void; onPickFace: (face: string | null) => void; onClose: () => void;
}) => (
  <>
    <div className="agent-color-backdrop" onClick={(e) => { e.stopPropagation(); onClose(); }} />
    <div className="agent-color-pop" onClick={(e) => e.stopPropagation()} role="menu" aria-label="Agent colour">
      {showHues && ORB_PALETTE.map((c) => (
        <button
          key={c.hue}
          type="button"
          className={`agent-color-swatch${Math.round(current) === c.hue ? ' is-active' : ''}`}
          style={{ '--h': c.hue } as CSSProperties}
          title={c.name}
          aria-label={c.name}
          onClick={() => onPickHue(c.hue)}
        />
      ))}
      <button type="button" className={`agent-color-swatch${face === null ? ' is-active' : ''}`} title="Letter" aria-label="Letter" onClick={() => onPickFace(null)}>{letter}</button>
      {FACES.map((f) => (
        <button key={f} type="button" className={`agent-color-swatch${face === f ? ' is-active' : ''}`} title="Face" aria-label="Face" onClick={() => onPickFace(f)}>{f}</button>
      ))}
    </div>
  </>
);

// Status pill: green "Ready" by default; override colour inline for the rest.
const statusPresentation: Record<string, { label: string; color?: string }> = {
  idle: { label: 'Ready' },
  paused: { label: 'Paused', color: '#a4762e' },   // never "Ready" for an agent the platform parked
  working: { label: 'Working', color: '#a4762e' },
  error: { label: 'Error', color: '#9c4434' },
  terminated: { label: 'Ended', color: 'var(--dojo3-ink-4)' },
};

const formatUptime = (seconds: number): string => {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  return `${Math.floor(seconds / 86400)}d ${Math.floor((seconds % 86400) / 3600)}h`;
};

export const AgentCard = ({ agent, models, providerNameById, onModelChanged, index = 0 }: AgentCardProps) => {
  const navigate = useNavigate();
  const toast = useToast();
  const nowDoing = useNowDoing(agent.id);
  const { selectAgent, agentId: activeAgentId, primaryId } = useActiveAgent();
  const [changingModel, setChangingModel] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmTerminate, setConfirmTerminate] = useState(false);
  const [senseiRole, setSenseiRole] = useState<string | null>(null);
  const [colorOpen, setColorOpen] = useState(false);
  // Local override so a freshly-picked colour shows immediately (the agent prop
  // only refreshes on reload). null = use the agent's stored/derived hue.
  const [localHue, setLocalHue] = useState<number | null>(null);
  // undefined = use the stored face; null = the letter.
  const [localFace, setLocalFace] = useState<string | null | undefined>(undefined);
  const face = localFace === undefined ? chosenFace(agent.config) : localFace;

  useEffect(() => {
    if (agent.classification === 'sensei') {
      getSenseiRoles().then(roles => {
        setSenseiRole(roles[agent.id] ?? null);
      });
    }
  }, [agent.id, agent.classification]);

  const badge = classificationBadge[agent.classification] ?? classificationBadge.apprentice;
  const isThisPrimary = primaryId != null && agent.id === primaryId;
  // One hue for both the avatar box and the orb. Primary is always champagne.
  const hue = isThisPrimary ? CHAMPAGNE_HUE : (localHue ?? resolveAgentHue(agent, false));
  const status = statusPresentation[agent.status] ?? statusPresentation.idle;
  // A parked agent's true cause (the server's owner-facing words) rides the pill as its tooltip.
  const parkedCause = agent.status === 'paused' ? agent.parkedCause ?? undefined : undefined;

  const pickColor = async (h: number) => {
    const prev = hue;
    setLocalHue(h);
    setColorOpen(false);
    // Live-update the orb if this agent is the active one.
    if (activeAgentId === agent.id) selectAgent({ id: agent.id, name: agent.name, hue: h });
    const res = await api.updateAgentConfig(agent.id, { config: { orbHue: h } });
    if (!res.ok) {
      // The server refused the colour: put the old one back on the card and the orb, and say why.
      setLocalHue(prev);
      if (activeAgentId === agent.id) selectAgent({ id: agent.id, name: agent.name, hue: prev });
      toast.error(res.error ?? 'The colour could not be saved.');
    }
  };
  // A face is display-only: it never reaches the orb, so unlike pickColor it leaves the active agent alone.
  const pickFace = async (next: string | null) => {
    const prev = face;
    setLocalFace(next);
    setColorOpen(false);
    // face: null is sent explicitly for Letter: the stored config merges keys, so a missing key would keep the old face.
    const res = await api.updateAgentConfig(agent.id, { config: { face: next } });
    if (!res.ok) {
      setLocalFace(prev);
      toast.error(res.error ?? 'The face could not be saved.');
    }
  };
  const isAuto = agent.modelId === 'auto';

  // The Stop button is offered by the RULE, not by the status: a background media job
  // outlives its turn, so an agent reading `idle` can still have work the button would cut.
  const stop = stopAffordance(agent);
  const isTerminated = agent.status === 'terminated';
  const canDismiss = agent.classification !== 'sensei' && !isTerminated;
  const canDelete = agent.classification !== 'sensei' && isTerminated;

  const handleModelChange = async (modelId: string) => {
    setSaving(true);
    const result = await api.setAgentModel(agent.id, modelId);
    if (result.ok) onModelChanged();
    else toast.error(result.error ?? 'The model could not be changed.');
    setSaving(false);
    setChangingModel(false);
  };

  // A purge that the server refuses must say why, so the card does not vanish as
  // if it had worked.
  const handlePurge = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const r = await api.purgeAgent(agent.id);
    if (r.ok) {
      onModelChanged();
    } else {
      toast.error(r.error ?? 'The agent could not be deleted.');
    }
    setConfirmDelete(false);
  };

  const cardStyle = {
    '--h': hue,
    '--ci': `${index * 35}ms`,
    position: 'relative',
    cursor: 'pointer',
    opacity: agent.status === 'terminated' ? 0.55 : 1,
  } as CSSProperties;

  // Light scrim for the confirm overlays, sized to the card radius.
  const scrimStyle: CSSProperties = {
    position: 'absolute',
    inset: 0,
    borderRadius: 18,
    background: 'rgba(60,46,30,0.55)',
    color: '#fdf6ea',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    flexWrap: 'wrap',
    padding: '0 12px',
    zIndex: 10,
  };

  return (
    <article
      className="agent-card"
      style={cardStyle}
      onClick={() => { selectAgent({ id: agent.id, name: agent.name, hue: isThisPrimary ? undefined : hue }); navigate('/'); }}
      draggable={agent.classification !== 'sensei' && window.innerWidth >= 768}
      onDragStart={(e) => {
        if (agent.classification === 'sensei' || window.innerWidth < 768) { e.preventDefault(); return; }
        e.dataTransfer.setData('agent-id', agent.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      title={`Chat with ${agent.name}`}
    >
      <header className="agent-card__head">
        <div className="agent-card__avatar-wrap" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="agent-card__avatar agent-card__avatar--btn"
            onClick={() => setColorOpen((o) => !o)}
            title={isThisPrimary ? `Set ${agent.name}'s face` : `Set ${agent.name}'s colour`}
            aria-haspopup="menu"
            aria-expanded={colorOpen}
          >
            {face ?? agent.name.charAt(0).toUpperCase()}
          </button>
          {colorOpen && (
            <AvatarPicker
              current={hue}
              face={face}
              letter={agent.name.charAt(0).toUpperCase()}
              showHues={!isThisPrimary}
              onPickHue={pickColor}
              onPickFace={pickFace}
              onClose={() => setColorOpen(false)}
            />
          )}
        </div>
        <div className="agent-card__id min-w-0">
          <div className="agent-card__name min-w-0">
            <span className={`badge ${badge.cls} shrink-0`}>{badge.label}</span>
            <span className="truncate" title={agent.name}>{agent.name}</span>
          </div>
          {senseiRole && <div className="agent-card__role">{senseiRole}</div>}
          {agent.status === 'working' && nowDoing && <div className="agent-card__role">{nowDoing}</div>}
        </div>
        <span className="status" title={parkedCause} style={status.color ? { color: status.color } : undefined}>
          <i style={status.color ? { background: status.color, boxShadow: 'none' } : undefined} />
          {status.label}
        </span>
        <button
          type="button"
          className="agent-card__cog"
          title="Agent details and settings"
          aria-label={`${agent.name} details and settings`}
          onClick={(e) => { e.stopPropagation(); navigate(`/agents/${agent.id}`); }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </header>

      <dl className="agent-card__stats">
        <div>
          <dt>Model</dt>
          {changingModel ? (
            <dd>
              <select
                value={isAuto ? 'auto' : (agent.modelId ?? '')}
                onChange={(e) => { e.stopPropagation(); handleModelChange(e.target.value); }}
                disabled={saving}
                autoFocus
                onBlur={() => !saving && setChangingModel(false)}
                onClick={(e) => e.stopPropagation()}
                className="field field--select"
                style={{ height: 28, lineHeight: '26px', fontSize: 11, maxWidth: 170 }}
              >
                <option value="auto">Auto (Smart Router)</option>
                {models.map((m) => <AgentModelOption key={m.id} model={m} helper={agent.isHelper} label={`${m.name}${providerNameById[m.providerId] ? ` (${providerNameById[m.providerId]})` : ''}`} />)}
              </select>
            </dd>
          ) : (
            <dd
              className={isAuto ? 'acc' : undefined}
              onClick={(e) => { e.stopPropagation(); setChangingModel(true); }}
              style={{ cursor: 'pointer' }}
              title="Change model"
            >
              {isAuto
                ? 'Auto (Router)'
                : agent.model?.name || 'Not set'}
            </dd>
          )}
        </div>
        <div>
          <dt>Uptime</dt>
          <dd>{formatUptime(agent.uptime)}</dd>
        </div>
        <div>
          <dt>Messages</dt>
          <dd>{agent.messageCount.toLocaleString()}</dd>
        </div>
      </dl>

      {/* Inline actions: stop (working), dismiss (non-sensei active) */}
      {(stop.show || canDismiss) && (
        <div className="tagrow" style={{ marginTop: 11 }} onClick={(e) => e.stopPropagation()}>
          {stop.show && (
            <button
              type="button"
              className="group__action"
              title={stop.why}
              onClick={async (e) => { e.stopPropagation(); const r = await api.stopAgent(agent.id); if (!r.ok) toast.error(r.error ?? 'The stop did not go through.'); else toast.info(r.data.said); onModelChanged(); }}
            >
              {stop.label}
            </button>
          )}
          {canDismiss && (
            <button
              type="button"
              className="group__action"
              style={{ color: 'var(--dojo3-rust)' }}
              onClick={(e) => { e.stopPropagation(); setConfirmTerminate(true); }}
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Delete for terminated non-sensei */}
      {canDelete && (
        <div className="tagrow" style={{ marginTop: 11 }} onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="group__action"
            style={{ color: 'var(--dojo3-rust)' }}
            onClick={(e) => { e.stopPropagation(); setConfirmDelete(true); }}
          >
            Delete agent
          </button>
        </div>
      )}

      {/* Dismiss/terminate confirm */}
      {confirmTerminate && (
        <div style={scrimStyle} onClick={(e) => e.stopPropagation()}>
          <span style={{ fontSize: 12 }}>Dismiss {agent.name}?</span>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={async (e) => { e.stopPropagation(); const r = await api.terminateAgent(agent.id); if (!r.ok) toast.error(r.error ?? 'The agent could not be dismissed.'); onModelChanged(); setConfirmTerminate(false); }}
          >
            Yes
          </button>
          <button
            type="button"
            className="btn btn--sm"
            onClick={(e) => { e.stopPropagation(); setConfirmTerminate(false); }}
          >
            No
          </button>
        </div>
      )}

      {/* Delete confirm */}
      {confirmDelete && (
        <div style={scrimStyle} onClick={(e) => e.stopPropagation()}>
          <span style={{ fontSize: 12 }}>Delete permanently?</span>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={handlePurge}
          >
            Yes
          </button>
          <button
            type="button"
            className="btn btn--sm"
            onClick={(e) => { e.stopPropagation(); setConfirmDelete(false); }}
          >
            Cancel
          </button>
        </div>
      )}
    </article>
  );
};
