import { useEscape } from '../lib/escape';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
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
import { RecallCanvas } from './RoomTools';
import { ContextGauge } from './ContextGauge';
import { usePresence } from './PresenceProvider';
import { BrowserButton } from './BrowserPanel';
import { PageTrail, RoomHeader, RoomMenu } from './ui/RoomMenu';
import { Button, Dialog, Icon } from './ui';

interface Dojo3StageProps {
  children: ReactNode;
  composer: ReactNode;
  jumpToLatest?: ReactNode;
  agentName: string;
  isWorking: boolean;
  /** The agent is running a turn, shown in the chat or not. */
  agentWorking: boolean;
  wordyMode: boolean;
  onToggleWordyMode: () => void;
  onNewSession: () => void | Promise<void>;
  /** He chose a section, Chat among them. */
  onVisit: () => void;
  panel?: { content: ReactNode } | null;
}

type Menu = 'ring' | 'list' | null;

function useRoomFocus(pageOpen: boolean, menu: Menu, path: string) {
  const chatRef = useRef<HTMLElement>(null);
  const pageRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const previous = useRef({ page: false, menu: null as Menu, path: '' });

  useLayoutEffect(() => {
    const stage = stageRef.current;
    const held = document.activeElement;
    const last = previous.current;
    previous.current = { page: pageOpen, menu, path };
    const chat = chatRef.current;
    const nav = stage?.querySelector('#room-nav');
    const orb = stage?.querySelector<HTMLElement>('.dojo3-orb-hit');
    const loose = !held || held === document.body;
    const navigating = loose || held === orb || held.closest('#room-nav, .room-head, .room-trail');
    chat?.toggleAttribute('inert', pageOpen);
    nav?.toggleAttribute('inert', !menu);
    if (menu) nav?.querySelector('button')?.focus({ preventScroll: true });
    else if (pageOpen && (!last.page || path !== last.path) && (navigating || chat?.contains(held))) {
      pageRef.current?.focus({ preventScroll: true });
    } else if (!pageOpen && last.page && navigating) orb?.focus({ preventScroll: true });
    else if (last.menu && navigating) {
      const key = last.menu === 'list' ? stage?.querySelector<HTMLElement>('.room-menu-key') : orb;
      key?.focus({ preventScroll: true });
    }
  }, [pageOpen, menu, path]);
  return { chatRef, pageRef, stageRef };
}

function useRoomNavigation(pageOpen: boolean, onVisit: () => void) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [menu, setMenu] = useState<Menu>(null);
  const refs = useRoomFocus(pageOpen, menu, pathname);
  const visit = (path: string) => {
    setMenu(null);
    onVisit();
    if (pathname !== path) navigate(path);
  };
  useEscape(pageOpen || !!menu, () => menu ? setMenu(null) : navigate('/'), true);
  useEffect(() => {
    if (!menu && !pageOpen) return;
    const outside = (e: PointerEvent) => {
      const target = e.target;
      // While the shade fades, the fade lies over the page and every press lands on the root element.
      if (!(target instanceof Element) || target === document.documentElement || document.querySelector('[aria-modal="true"]') ||
          target.closest('.popup, .fixed.inset-0, .dojo3-notes, .dojo3-orb-hit, #room-nav, .room-menu-key')) return;
      if (menu) setMenu(null);
      else if (!target.closest('.dojo3-panel, .room-head, .room-agent, .composer, .voice-capsule, .dojo3-dock')) navigate('/');
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [menu, pageOpen, navigate]);
  return { ...refs, menu, setMenu, visit };
}

function useCanvasEvents() {
  const activeAgent = useActiveAgent();
  const { subscribe } = useWebSocket();
  const { open: openDock, collapseRemote } = useRightDock();
  useEffect(()=>subscribe('activity:changed',()=>window.dispatchEvent(new Event('dojo-browser'))),[subscribe]);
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

  // Another device collapsed the canvas, mirror it here,
  // but only when it's the canvas of the agent this device is viewing.
  useEffect(() => {
    const unsub = subscribe('dock:collapse', (e) => {
      if (e.type !== 'dock:collapse') return;
      if (e.agentId !== activeAgent.agentId) return;
      collapseRemote();
    });
    return unsub;
  }, [subscribe, collapseRemote, activeAgent.agentId]);

}

function useGrabber() {
  const { setWidth, setHeight } = useRightDock();
  const [resizing, setResizing] = useState(false);
  const startResize = (e: React.PointerEvent<HTMLElement>) => {
    e.preventDefault();
    setResizing(true);
    const el = e.currentTarget;
    const vertical = el.getAttribute('aria-orientation') === 'vertical';
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => vertical ? setWidth(window.innerWidth - ev.clientX) : setHeight(ev.clientY);
    const stop = () => {
      setResizing(false);
      el.removeEventListener('pointermove', move);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('lostpointercapture', stop, { once: true });
  };
  return { resizing, startResize };
}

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
  onVisit,
  panel,
}: Dojo3StageProps) {
  const { menu, setMenu, visit, stageRef, chatRef, pageRef } = useRoomNavigation(!!panel, onVisit);
  const { resizing, startResize } = useGrabber();
  useCanvasEvents();
  const dojoOrb = useDojoOrb();
  const activeAgent = useActiveAgent();
  const isPrimary = activeAgent.isPrimary;
  const techSession = useTechniqueSession();
  const { dock, width: dockWidth, height: dockHeight, close } = useRightDock();
  const [activity, setActivity] = useState('');
  const [full, setFull] = useState(false);
  const [reset, setReset] = useState(false);
  const media = !!dock && isMediaDock(dock);
  useEffect(() => { if (!media) setFull(false); }, [media]);
  const compact = !!panel || !!dock;
  const agent = agentName || 'the Dojo';
  const leave = techSession.active ? 'Leave training' : !isPrimary ? 'Back to ' + (activeAgent.primaryName || 'the Dojo') : '';
  const { isAway } = usePresence();
  useOrbActivity(activeAgent.agentId, agentWorking && !techSession.active);
  /* Orb STATE (idle/thinking/listening/speaking) is owned by the composer,
     which has both the agent's working flag AND the live voice state, so a
     voice session can drive listening/speaking without fighting this effect.
     The stage still owns the presence emotion (sleepy when "out"). */
  useEffect(() => {
    dojoOrb.setRest(isAway ? 'sleepy' : null);
  }, [isAway, dojoOrb]);

  /* Per-agent hue: the orb takes on the active agent's colour, the same hue as
     that agent's avatar box. The primary keeps the theme's own
     (null = no shift); a selected sub-agent uses its chosen colour, falling back
     to a stable derived hue if none was picked. */
  useEffect(() => {
    dojoOrb.setHue(isPrimary ? null : (activeAgent.activeHue ?? agentHue(activeAgent.agentId)));
  }, [activeAgent.agentId, activeAgent.activeHue, isPrimary, dojoOrb]);

  const [layout, setLayout] = useState<Menu>('list');
  const toggle = (kind: Menu) => {
    if (!menu) setLayout(kind);
    setMenu(menu ? null : kind);
  };
  const back = () => {
    if (panel || techSession.active) visit('/');
    else if (media) { setMenu(null); close(); }
    else toggle('ring');
  };
  const orbState = isWorking ? 'thinking' : isAway ? 'sleepy' : 'idle';
  const size = media ? <Button kind="icon" className="room-size" tip={full ? 'Split screen' : 'Full screen'}
    onClick={() => setFull(!full)}><Icon name={full ? 'shrink' : 'expand'} /></Button> : null;

  return (
    <div
      className={`dojo3-stage ${full && media ? 'dock-full' : ''} ${panel ? 'panel-open' : ''} ${isAway ? 'is-out' : ''} ${dock ? 'dock-open' : ''} ${dock && !media ? 'dock-form' : ''} ${resizing ? 'is-resizing' : ''}`}
      data-orb-state={orbState}
      style={{ '--dock-w': dock ? `${dockWidth}px` : '0px', '--dock-h': dock ? `${dockHeight}px` : '0px' } as CSSProperties}
    >
      <div ref={stageRef} className="dojo3-stage__main room" data-menu={menu ?? 'closed'} data-layout={layout} data-compact={compact}>
        <DojoOrb stageRef={stageRef} onActivity={setActivity} />
        <Button kind="icon" className="dojo3-orb-hit" onClick={back} aria-label={compact ? 'Back to ' + (techSession.active ? activeAgent.agentName : agent) : 'Dojo menu'}
          aria-controls={compact ? undefined : 'room-nav'} aria-expanded={compact ? undefined : !!menu}>
          {!compact && menu && <Icon name="x" />}
        </Button>
        <RoomHeader expanded={!!menu} toggle={() => toggle('list')} visit={visit} label={leave}
          leave={() => { setMenu(null); if (techSession.active) visit('/'); else activeAgent.selectAgent(null); }}>
          {!techSession.active && activeAgent.isPrimary && <BrowserButton agentId={activeAgent.agentId} />}
          {!techSession.active && <RecallCanvas />}
        </RoomHeader>
        <div className="room-agent">
          <span key={agent} className="room-name" data-tip={agent}>{agent}</span>
          <span className="room-activity" aria-hidden="true" data-idle={activity === 'Ready'}>{activity}</span>
          {!techSession.active && <ContextGauge agentId={activeAgent.agentId} />}
        </div>
        <Dojo3Notifications hidden={!!menu} />
        <RoomMenu expanded={!!menu} visit={visit} wordy={wordyMode}
          toggleWordy={() => { onToggleWordyMode(); setMenu(null); }}
          reset={() => setReset(true)} />
        {reset && (
          <Dialog title="Reset conversation?" onClose={() => setReset(false)}>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setReset(false)}>Cancel</Button>
              <Button kind="danger" onClick={() => { setReset(false); setMenu(null); void onNewSession(); }}>Reset</Button>
            </div>
          </Dialog>
        )}
        <main ref={chatRef} className="dojo3-chat" aria-label={`Conversation with ${agent}`}>
          {children}
        </main>
        {panel && (
          <section ref={pageRef} className="dojo3-panel" tabIndex={-1} aria-labelledby="page-title">
            <PageTrail close={() => visit('/')} />
            <div className="dojo3-panel__body dojo3-pbody">{panel.content}</div>
          </section>
        )}
        {jumpToLatest}
        {composer}
      </div>

      {media && (
        <div
          className="dojo3-dock-resizer"
          onPointerDown={startResize}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize dock"
        />
      )}
      <aside className="dojo3-dock" aria-hidden={!dock}>
        {dock && <RightDock dock={dock} size={size} />}
        {media && (
          <div
            className="dojo3-dock-resizer--bottom"
            onPointerDown={startResize}
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize canvas"
          />
        )}
      </aside>

    </div>
  );
}
