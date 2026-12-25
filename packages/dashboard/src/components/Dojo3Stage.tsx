import { useEscape } from '../lib/escape';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useWebSocket } from '../hooks/useWebSocket';
import { DojoOrb } from './orb/DojoOrb';
import { useDojoOrb } from './orb/OrbProvider';
import { useOrbActivity } from './orb/useOrbActivity';
import { useActiveAgent } from './ActiveAgentProvider';
import { agentHue } from '../lib/agent-hue';
import { useTechniqueSession } from './TechniqueSessionProvider';
import { useRightDock, isMediaDock } from './RightDockProvider';
import { RightDock } from './RightDock';
import { Dojo3Notifications } from './Dojo3Notifications';
import { ContextGauge } from './ContextGauge';
import { usePresence } from './PresenceProvider';
import { Button, Icon } from './ui';

interface Dojo3StageProps {
  children: ReactNode;
  composer: ReactNode;
  /** Optional "jump to latest" button, floated above the composer at stage level
   *  (so it escapes the .dojo3-chat z-index:1 stacking context). Null/undefined
   *  when the view is pinned to the bottom. */
  jumpToLatest?: ReactNode;
  agentName: string;
  isWorking: boolean;
  /** The agent is running a turn, shown in the chat or not. */
  agentWorking: boolean;
  wordyMode: boolean;
  onToggleWordyMode: () => void;
  onNewSession: () => void | Promise<void>;
  panel?: { content: ReactNode } | null;
}

// The ten controls render as a wrapping cluster of labeled glass pills that
// blooms from beneath the orb (the tab-pill aesthetic the pages already use).
// Order is the reading order; each pill staggers in left-to-right (see render).
const fanItems = [
  { panel: 'agents', label: 'Agents', path: '/agents' },
  { panel: 'vault', label: 'Vault', path: '/memory' },
  { panel: 'techniques', label: 'Techniques', path: '/techniques' },
  { panel: 'tracker', label: 'Tracker', path: '/tracker' },
  { panel: 'files', label: 'Files', path: '/files' },
  { panel: 'ledger', label: 'Ledger', path: '/costs' },
  { panel: 'vitals', label: 'Vitals', path: '/health' },
  { panel: 'settings', label: 'Settings', path: '/settings' },
  { panel: 'trace', label: 'Wordy', path: null, trace: true },
  { panel: 'reset', label: 'Reset', path: null, destructive: true },
] as const;

export function Dojo3Stage({
  children,
  composer,
  jumpToLatest,
  agentName,
  isWorking,
  agentWorking,
  wordyMode,
  onToggleWordyMode,
  onNewSession,
  panel,
}: Dojo3StageProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const stageRef = useRef<HTMLDivElement>(null);
  const dojoOrb = useDojoOrb();
  const activeAgent = useActiveAgent();
  const isPrimary = activeAgent.isPrimary;
  const techSession = useTechniqueSession();
  const { dock, collapsed, width: dockWidth, height: dockHeight, open: openDock, reopen: reopenDock, collapseRemote, setWidth: setDockWidth, setHeight: setDockHeight } = useRightDock();
  const { subscribe } = useWebSocket();
  const [resizing, setResizing] = useState(false);
  const chatRef = useRef<HTMLElement>(null);
  const pageRef = useRef<HTMLElement>(null);
  const orbRef = useRef<HTMLButtonElement>(null);

  // The agent opens a canvas/iframe in the dock by emitting `dock:open`. Canvas
  // is per-agent: only open the dock when the event is for the agent the user is
  // currently viewing, so a BACKGROUND agent's auto-open never replaces the
  // viewed agent's canvas (it lands on its own slot, restored when you view it).
  useEffect(() => {
    const unsub = subscribe('dock:open', (e) => {
      if (e.type !== 'dock:open') return;
      if (e.agentId !== activeAgent.agentId) return;
      const d = e.data;
      if (d.kind === 'iframe' && d.url) openDock({ kind: 'iframe', title: d.title, url: d.url });
      else if (d.kind === 'screenshot' && d.url && d.sourceUrl) openDock({ kind: 'screenshot', title: d.title, url: d.url, sourceUrl: d.sourceUrl });
      else if (d.kind === 'canvas') openDock({ kind: 'canvas', title: d.title, html: d.html, url: d.url, path: d.path });
      else if (d.kind === 'screen') openDock({ kind: 'screen', title: d.title });
    });
    return unsub;
  }, [subscribe, openDock, activeAgent.agentId]);

  // Another device collapsed the canvas, mirror it here (show the edge handle),
  // but only when it's the canvas of the agent this device is viewing.
  useEffect(() => {
    const unsub = subscribe('dock:collapse', (e) => {
      if (e.type !== 'dock:collapse') return;
      if (e.agentId !== activeAgent.agentId) return;
      collapseRemote();
    });
    return unsub;
  }, [subscribe, collapseRemote, activeAgent.agentId]);

  // Drag the grabber between the chat and a media dock to resize (the chat
  // grows/shrinks inversely). Transition is disabled while dragging.
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    setResizing(true);
    // Capture the pointer ON THE GRABBER: the dock's iframe swallows page-level
    // pointer events, so capture keeps move/up routed to the grabber's listeners.
    const el = e.currentTarget as HTMLElement;
    const pointerId = e.pointerId;
    try { el.setPointerCapture(pointerId); } catch { /* not fatal */ }
    const onMove = (ev: PointerEvent) => setDockWidth(window.innerWidth - ev.clientX);
    const onUp = () => {
      setResizing(false);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      try { el.releasePointerCapture(pointerId); } catch { /* already released */ }
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  };

  // Mobile vertical resize: the canvas is a top panel and its bottom edge is the
  // grabber. clientY (distance from the top of the screen) IS the panel height.
  const startResizeV = (e: React.PointerEvent) => {
    e.preventDefault();
    setResizing(true);
    const el = e.currentTarget as HTMLElement;
    const pointerId = e.pointerId;
    try { el.setPointerCapture(pointerId); } catch { /* not fatal */ }
    const onMove = (ev: PointerEvent) => setDockHeight(ev.clientY);
    const onUp = () => {
      setResizing(false);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      try { el.releasePointerCapture(pointerId); } catch { /* already released */ }
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  };

  // Keep the orb centred in the (now narrower) main area when the dock opens,
  // closes, or is resized.
  useEffect(() => {
    const id = requestAnimationFrame(() => dojoOrb.resize());
    return () => cancelAnimationFrame(id);
  }, [dock, dockWidth, dockHeight, dojoOrb]);

  /* Drive the orb's task glyph (image/audio/song/video/compaction/dreamer/
     healer) from real engine work, and react to errors. */
  // In a technique session the turn is the trainer's, so no project of the selected agent's is being worked.
  useOrbActivity(activeAgent.agentId, agentWorking && !techSession.active);
  const [fanOpen, setFanOpen] = useState(false);
  const [resetArmed, setResetArmed] = useState(false);
  /* Presence (in the dojo / out) now lives in the composer's bottom-left, but
     the stage still needs it for the orb (sleepy when away) + `is-out` styling. */
  const { isAway } = usePresence();

  /* Orb STATE (idle/thinking/listening/speaking) is owned by the composer,
     which has both the agent's working flag AND the live voice state, so a
     voice session can drive listening/speaking without fighting this effect.
     The stage still owns the presence emotion (sleepy when "out"). */
  useEffect(() => {
    dojoOrb.setEmotion(isAway ? 'sleepy' : null);
  }, [isAway, dojoOrb]);

  /* Per-agent hue: the orb takes on the active agent's colour, the same hue as
     that agent's avatar box. The primary keeps the theme's own
     (null = no shift); a selected sub-agent uses its chosen colour, falling back
     to a stable derived hue if none was picked. */
  useEffect(() => {
    dojoOrb.setHue(isPrimary ? null : (activeAgent.activeHue ?? agentHue(activeAgent.agentId)));
  }, [activeAgent.agentId, activeAgent.activeHue, isPrimary, dojoOrb]);

  useEffect(() => {
    if (!fanOpen) setResetArmed(false);
  }, [fanOpen]);

  /* Esc steps back up: close the panel (back to chat) or close the fan. */
  useEscape(!!panel || fanOpen, () => { setFanOpen(false); if (panel) navigate('/'); }, true);

  /* The keyboard stays with the open page: the chat behind it is inert, and focus goes to the page and comes back to
     the orb. A field in use outside the chat, the message box above all, keeps its caret. */
  const pageOpen = !!panel;
  const pageWasOpen = useRef(false);
  useEffect(() => {
    const held = document.activeElement;
    const chat = chatRef.current;
    chat?.toggleAttribute('inert', pageOpen);
    const loose = !held || held === document.body;
    if (pageOpen) {
      if (loose || held === orbRef.current || held.closest('.dojo3-orb-fan') || chat?.contains(held)) pageRef.current?.focus({ preventScroll: true });
    } else if (pageWasOpen.current && loose) orbRef.current?.focus({ preventScroll: true });
    pageWasOpen.current = pageOpen;
  }, [pageOpen]);

  /* Click-away closes the front layer (throughout the dojo): an open fan folds
     back into the orb unless you click a lens or the orb; an open panel closes
     only on a click OUTSIDE it (the blurred chat at its edges) or on the
     orb/composer/close. A touch inside the panel, gaps included, keeps it open. */
  useEffect(() => {
    if (!fanOpen && !panel) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      // A notice is read and closed without leaving the page it is about.
      // A modal / overlay (Recruit Agent, New Contact, confirms, image lightbox)
      // is the front layer and owns its own dismissal, and it renders inside the
      // panel DOM, so it must never read as a click outside the panel:
      //   - a dialog open anywhere -> suppress entirely (it, or a tap beside it), and
      //   - a tap inside an open list or menu, or a full-screen overlay (the image lightbox) -> suppress for that tap.
      if (document.querySelector('[aria-modal="true"]') || t.closest('.popup, .fixed.inset-0, .dojo3-notes')) return;
      if (fanOpen) {
        if (!t.closest('.dojo3-orb-fan') && !t.closest('.dojo3-orb-hit')) {
          setFanOpen(false);
          setResetArmed(false);
        }
        return;
      }
      if (panel) {
        const onChrome = t.closest(
          '.dojo3-orb-hit, .dojo3-panel__close, .composer, .voice-capsule, .dojo3-wordmark',
        );
        // Inside the panel (content OR its padding/gaps) -> keep open. Only a
        // press on the area OUTSIDE the panel dismisses it.
        if (!onChrome && !t.closest('.dojo3-panel')) {
          setFanOpen(false);
          navigate('/');
        }
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [fanOpen, panel, navigate]);

  const handleOrbClick = () => {
    if (panel) {
      navigate('/');
      setFanOpen(false);
      return;
    }
    setFanOpen((open) => !open);
  };

  const handleFanClick = async (item: typeof fanItems[number]) => {
    if (item.panel === 'reset') {
      if (!resetArmed) {
        setResetArmed(true);
        window.setTimeout(() => setResetArmed(false), 3000);
        return;
      }
      setFanOpen(false);
      setResetArmed(false);
      await onNewSession();
      return;
    }
    if (item.panel === 'trace') {
      onToggleWordyMode();
      setFanOpen(false);
      return;
    }
    setFanOpen(false);
    if (item.path && location.pathname !== item.path) navigate(item.path);
  };

  const orbState = isWorking ? 'thinking' : isAway ? 'sleepy' : 'idle';

  // Wordmark: the ACTIVE agent's name (the primary's own name by default;
  // "DOJO" only until the name loads). In a technique session it shows the
  // trainer; clicking it exits the builder, like "Back to <primary>" for agents.
  const inTechSession = techSession.active;
  const wordmarkText = inTechSession
    ? (techSession.trainerName || 'Trainer')
    : (activeAgent.agentName || 'DOJO');
  const wordmarkIsAgent = inTechSession || !isPrimary;
  /* Only a sub-agent / trainer wordmark is an action ("Back to the Dojo"). */
  const wordmarkStateLabel = wordmarkIsAgent
    ? `Back to ${activeAgent.primaryName || 'the Dojo'}`
    : '';
  const handleWordmarkClick = () => {
    if (inTechSession) { navigate('/'); }
    else if (!isPrimary) { activeAgent.selectAgent(null); }
  };

  const closePanel = () => {
    setFanOpen(false);
    navigate('/');
  };

  return (
    <div
      className={`dojo3-stage ${fanOpen ? 'fan-open' : ''} ${panel ? 'panel-open' : ''} ${isAway ? 'is-out' : ''} ${dock ? 'dock-open' : ''} ${resizing ? 'is-resizing' : ''}`}
      data-orb-state={orbState}
      style={{ '--dock-w': dock ? `${dockWidth}px` : '0px', '--dock-h': dock ? `${dockHeight}px` : '0px' } as CSSProperties}
    >
      <div ref={stageRef} className="dojo3-stage__main">
      <div className="dojo3-backdrop" aria-hidden="true" />
      <DojoOrb stageRef={stageRef} />
      <button
        type="button"
        className={`dojo3-wordmark ${wordmarkIsAgent ? 'is-agent' : ''}`}
        onClick={handleWordmarkClick}
        aria-label={wordmarkIsAgent ? `Talking to ${wordmarkText}, click to return to ${activeAgent.primaryName || 'the Dojo'}` : wordmarkText}
        disabled={!wordmarkIsAgent}
      >
        <span className="dojo3-wordmark__text">{wordmarkText}</span>
        <span className="dojo3-wordmark__dot" />
        <span className="dojo3-wordmark__state">{wordmarkStateLabel}</span>
      </button>
      {!inTechSession && <ContextGauge agentId={activeAgent.agentId} />}

      {/* tiered notification cards that drop in under the orb + drive its
          reaction (pulse / startle / held-red); consume the shared toast queue */}
      <Dojo3Notifications hidden={fanOpen} />

      <button
        ref={orbRef}
        type="button"
        className="dojo3-orb-hit"
        onClick={handleOrbClick}
        aria-label="Dojo menu"
        aria-expanded={fanOpen}
      />

      <nav className="dojo3-orb-fan" aria-label="Dojo controls" aria-hidden={!fanOpen}>
        {fanItems.map((item, i) => {
          const isReset = 'destructive' in item && item.destructive;
          const isTrace = 'trace' in item && item.trace;
          const armed = isReset && resetArmed;
          const traceOn = isTrace && wordyMode;
          const onRoute = item.path != null && location.pathname === item.path;
          const label = armed ? 'Confirm' : item.label;
          /* the first item that isn't a page (Trace) starts the chat-function
             group; a subtle divider sets Trace + Reset apart from the pages */
          const startsChatFns = item.path == null && fanItems[i - 1]?.path != null;
          /* stagger from the centre outward so the labels appear in step with
             the rail's center-out reveal */
          const center = (fanItems.length - 1) / 2;
          const delay = Math.round(Math.abs(i - center) * 34 + 60);
          return (
            <button
              key={item.panel}
              type="button"
              className={`dojo3-fan-btn ${isReset ? 'dojo3-fan-btn--reset' : ''} ${isTrace ? 'dojo3-fan-btn--trace' : ''} ${startsChatFns ? 'dojo3-fan-btn--sep' : ''} ${armed ? 'is-confirm' : ''} ${onRoute ? 'is-active' : ''}`}
              style={{ '--d': `${delay}ms` } as CSSProperties}
              aria-current={onRoute ? 'page' : undefined}
              aria-pressed={isTrace ? traceOn : undefined}
              onClick={() => { void handleFanClick(item); }}
            >
              {label}
              {isTrace && traceOn && <span className="dojo3-fan-btn__dot" aria-hidden="true" />}
            </button>
          );
        })}
      </nav>

      <main ref={chatRef} className="dojo3-chat" aria-label={`Conversation with ${agentName || 'the Dojo'}`}>
        {children}
      </main>

      {panel && (
        <section ref={pageRef} className="dojo3-panel" tabIndex={-1} aria-labelledby="page-title">
          <div className="dojo3-panel__body dojo3-pbody">{panel.content}</div>
        </section>
      )}

      {/* The one way out of every panel: outside the scroll container, so it stays on screen. */}
      {panel && (
        <Button kind="icon" tip="Close" className="dojo3-panel__close" onClick={closePanel}><Icon name="x" /></Button>
      )}

      <div className="dojo3-haze dojo3-haze--top" aria-hidden="true">
        <i /><i /><i /><i /><i />
      </div>
      <div className="dojo3-haze dojo3-haze--bottom" aria-hidden="true">
        <i /><i /><i /><i /><i />
      </div>

      {jumpToLatest}
      {composer}
      </div>

      {dock && isMediaDock(dock) && (
        <div
          className="dojo3-dock-resizer"
          onPointerDown={startResize}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize dock"
        />
      )}
      <aside className="dojo3-dock" aria-hidden={!dock}>
        {dock && <RightDock dock={dock} />}
        {dock && isMediaDock(dock) && (
          <div
            className="dojo3-dock-resizer--bottom"
            onPointerDown={startResizeV}
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize canvas"
          />
        )}
      </aside>

      {/* Re-open handle: when the canvas is collapsed (closed but remembered), a
          slider tab sits on the right edge (top on mobile). Click to re-open it
          with its previous content. Persisted, so it survives refresh/devices. */}
      {!dock && collapsed && (
        <button
          type="button"
          className="dojo3-dock-handle"
          onClick={reopenDock}
          aria-label={collapsed.title ? `Re-open canvas: ${collapsed.title}` : 'Re-open canvas'}
          data-tip={collapsed.title ? `Re-open: ${collapsed.title}` : 'Re-open canvas'}
        >
          <span className="dojo3-dock-handle__grip" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
