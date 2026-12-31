import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getCanvas, setCanvasStatus } from '../lib/api';
import { persistedToDockSpec } from './right-dock-canvas';
import { useActiveAgent } from './ActiveAgentProvider';
import { useToast } from '../hooks/useToast';
import { useWebSocket } from '../hooks/useWebSocket';
import { useYours } from '../hooks/useYours';

// Which docks collapse + persist (canvas, iframe, screenshot); the rest, a borrowed document among them, just close.
function isCollapsibleDock(d: DockSpec | null): boolean {
  if (d?.kind === 'canvas' && d.borrowed) return false;
  return d?.kind === 'canvas' || d?.kind === 'iframe' || d?.kind === 'screenshot';
}

declare global {
  interface Window {
    /** Open/close the right dock imperatively (agent bridge / console / tests). */
    dojoDock?: { open: (spec: DockSpec) => void; close: () => void };
  }
}

// The right dock: a side region that slides the dojo interface left and takes the freed space.
// It lives in the persistent shell so the dock survives panel navigation.
// Dock kinds: canvas (agent docs/HTML), iframe (a live site), screen, screenshot, panel (React, own chrome).
export type DockSpec =
  // `borrowed`: a file he opened from a message, not the viewed agent's canvas, so no switch of agent replaces it.
  | { kind: 'canvas'; title?: string; html?: string; url?: string; path?: string; borrowed?: boolean }
  | { kind: 'iframe'; title?: string; url: string }
  | { kind: 'screenshot'; title?: string; url: string; sourceUrl: string }
  | { kind: 'browser'; agentId: string; request?:string; title?: string }
  // `automatic`: it follows an agent's work on the Mac; `asked` when the person called it back himself. `handed`: it stayed because the work ended with the Mac handed to him.
  | { kind: 'screen'; title?: string; automatic?: 'offered' | 'asked'; handed?: boolean; behind?: DockSpec | null }
  | { kind: 'panel'; title?: string; content: ReactNode };

// Media docks (everything but 'panel') get the resize grabber and the refresh/close header.
export function isMediaDock(d: DockSpec | null): boolean {
  return d?.kind === 'canvas' || d?.kind === 'iframe' || d?.kind === 'screenshot' || d?.kind === 'screen' || d?.kind === 'browser';
}

export interface RightDockApi {
  dock: DockSpec | null;
  collapsed: DockSpec | null;
  /** The Dojo has answered who the viewed agent is, and its canvas is read or could not be. */
  known: boolean;
  width: number;
  height: number;
  open: (spec: DockSpec) => void;
  /** User-initiated close: a canvas collapses for later; others close. */
  close: () => void;
  /** Re-open the folded canvas. */
  reopen: () => void;
  watchMac?: () => void;
  collapseRemote: () => void;
  setWidth: (w: number) => void;
  setHeight: (h: number) => void;
}

const RightDockContext = createContext<RightDockApi | null>(null);

const DEFAULT_WIDTH = 620;
const MIN_WIDTH = 340;
// Mobile top panel: half the viewport default keeps the latest chat and the composer visible below.
const DEFAULT_HEIGHT_RATIO = 0.5;
const MIN_HEIGHT = 180;
const initialHeight = (): number =>
  typeof window !== 'undefined' ? Math.round(window.innerHeight * DEFAULT_HEIGHT_RATIO) : 360;

const FALLBACK: RightDockApi = {
  dock: null,
  collapsed: null,
  known: true,
  width: DEFAULT_WIDTH,
  height: 360,
  open: () => {},
  close: () => {},
  reopen: () => {},
  collapseRemote: () => {},
  setWidth: () => {},
  setHeight: () => {},
};

// The runs of work on the Mac whose view he closed, kept for this tab across a reload.
const CLOSED_RUNS = 'dojo_closed_mac_views';
const closedRuns = (): string[] => { try { return JSON.parse(sessionStorage.getItem(CLOSED_RUNS) ?? '[]') as string[]; } catch { return []; } };

export function RightDockProvider({ children }: { children: ReactNode }) {
  const [dock, setDock] = useState<DockSpec | null>(null);
  // The retained canvas spec while minimised for later (dock === null).
  const [collapsed, setCollapsed] = useState<DockSpec | null>(null);
  // The agent whose canvas was asked for and answered; `read` is false when the read failed.
  const [knownFor, setKnownFor] = useState<{ agentId: string; read: boolean } | null>(null);
  const [width, setWidthState] = useState(DEFAULT_WIDTH);
  const [height, setHeightState] = useState(initialHeight);

  // The canvas is per-agent: the dock shows the viewed agent's slot; collapse/re-open record on it.
  const activeAgent = useActiveAgent();
  // Tolerate a tree with no ToastProvider above (a bare test mount) rather than throw here.
  let toastError: ((m: string) => void) | null = null;
  try { toastError = useToast().error; } catch { /* no ToastProvider above */ }
  let socket;
  try { socket = useWebSocket(); } catch { /* no socket above (a bare mount) */ }
  const reconnectCount = socket?.reconnectCount ?? 0;
  const live = socket?.screenWork;
  const yours = useYours();
  const [visible, setVisible] = useState(() => !document.hidden);
  useEffect(() => {
    const sync = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);

  // The Mac is shared across agents. Cover ordinary media locally and leave interactive docks alone.
  const [dismissed, setDismissed] = useState(closedRuns);
  const dismiss = useCallback((runs: string[]) => { setDismissed(runs); try { sessionStorage.setItem(CLOSED_RUNS, JSON.stringify(runs)); } catch { /* kept until a reload */ } }, []);
  const dismissedRef = useRef(dismissed);
  dismissedRef.current = dismissed;
  const [asked, setAsked] = useState<string>();
  // The screen he opened or kept. Like the automatic view it stands before a canvas, which stays as he left it.
  const [screen, setScreen] = useState<DockSpec | null>(null);
  // The work that ended with the Mac handed to him: its view stays as the hand-over's, until the Mac is worked on again or he closes it.
  const [last, setLast] = useState(live);
  const [held, setHeld] = useState<typeof live>(null);
  if (live !== last) {
    setLast(live);
    setHeld(!live && last && !dismissed.includes(last.runId) && yours.some((i) => i.mac && i.agentId === last.agentId) ? last : null);
  }
  const work = live ?? held;
  const available = work && visible && !screen && (!dock || isCollapsibleDock(dock));
  const following = available && !dismissed.includes(work.runId);
  const shownDock = useMemo<DockSpec | null>(() => screen ? { ...screen, behind: dock } : following
    ? { kind: 'screen', behind: dock, ...(live ? { automatic: live.runId === asked ? 'asked' : 'offered', title: `${live.agentName} is using the Mac` } : { handed: true }) }
    : dock, [screen, following, dock, live, asked]);
  const watchMac = useCallback(() => { setAsked(work?.runId); dismiss(dismissedRef.current.filter((r) => r !== work?.runId)); }, [work?.runId, dismiss]);
  const runRef = useRef<string>();
  runRef.current = following || screen ? work?.runId : undefined;
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const toastErrorRef = useRef(toastError);
  toastErrorRef.current = toastError;
  const agentIdRef = useRef(activeAgent.agentId);
  agentIdRef.current = activeAgent.agentId;

  // Live mirrors so the stable callbacks below read current state without
  // re-creating themselves (and without side effects inside a state updater).
  const dockRef = useRef<DockSpec | null>(null);
  dockRef.current = dock;
  const collapsedRef = useRef<DockSpec | null>(null);
  collapsedRef.current = collapsed;
  const touched = useRef(0);   // how often a canvas was opened, folded or brought back here

  const open = useCallback((spec: DockSpec) => {
    const before = dockRef.current;   // read here: the updater may run after the ref has moved on
    setHeld(null);
    if (spec.kind === 'screen') { setScreen(spec); if (!isCollapsibleDock(before)) setDock(null); return; }
    setScreen(null);
    if (isCollapsibleDock(spec)) touched.current++;
    // A dock that is no canvas (the Technique Mat) only stands before the canvas, which stays to come back to.
    if(before?.kind==='browser' && isCollapsibleDock(spec)){setCollapsed(spec);return;}
    setCollapsed((kept) => isCollapsibleDock(spec) ? null : isCollapsibleDock(before) ? before : kept);
    setDock(spec);
  }, []);

  // User closed the dock: a canvas (the persistent surface) collapses for later and the
  // server remembers it (collapsed status, content kept); transient docks just close.
  const close = useCallback(() => {
    const cur = dockRef.current;
    if (runRef.current) dismiss([...dismissedRef.current, runRef.current].slice(-20));
    if (runRef.current || screenRef.current) { setScreen(null); setHeld(null); return; }
    if (isCollapsibleDock(cur)) {
      touched.current++;
      setCollapsed(cur);
      const forAgent = agentIdRef.current;
      void setCanvasStatus(forAgent, 'collapsed').then((res) => {
        // The server still has it open: put the screen back so it tells the truth.
        if (res.ok || agentIdRef.current !== forAgent) return;
        setDock(cur);
        setCollapsed(null);
        toastErrorRef.current?.('Could not close the canvas. Please try again.');
      });
    }
    setDock(null);
  }, [dismiss]);

  // Re-open the folded canvas: POST so the server persists open and broadcasts to other devices.
  const reopen = useCallback(() => {
    const c = collapsedRef.current;
    if (c) {
      touched.current++;
      setDock(c);
      setCollapsed(null);
      const forAgent = agentIdRef.current;
      void setCanvasStatus(forAgent, 'open').then((res) => {
        // A failed reopen leaves the canvas's button in place.
        if (res.ok || agentIdRef.current !== forAgent) return;
        setDock(null);
        setCollapsed(c);
        toastErrorRef.current?.('Could not re-open the canvas. Please try again.');
      });
    }
  }, []);

  // Another device closed the canvas (dock:collapse): mirror it locally, no re-POST (no echo loop).
  const collapseRemote = useCallback(() => {
    const cur = dockRef.current;
    if (!isCollapsibleDock(cur)) return;
    setCollapsed(cur);
    setDock(null);
  }, []);

  // Restore the VIEWED agent's persisted canvas: what makes it survive a refresh, a server restart
  // and a move between devices. Re-runs when the viewed agent changes, so switching swaps to that
  // agent's canvas or clears the dock; a transient dock is not per-agent, so it is left alone. A
  // failed read says nothing about the agent being viewed and what is on screen belongs to the agent
  // before it: clear it, toast, open nothing. A reconnect asks again, for what changed while the page slept;
  // when that read fails, what is on screen is this agent's own and stays.
  const readOnce = useRef(false);
  const loadRef = useRef<(agentId: string, isCancelled: () => boolean) => void>(() => {});
  loadRef.current = (agentId, isCancelled) => {
    // What is opened while this read is out stays, and so does what is folded or brought back of this agent's own.
    // Until the agent is known its reads count as one.
    const before = readOnce.current ? touched.current : 0;
    const own = knownFor?.read && knownFor.agentId === agentId;
    const touchedSince = () => touched.current !== before && (own || isCollapsibleDock(dockRef.current));
    const failed = () => {
      if (isCancelled()) return;
      if (knownFor?.read && knownFor.agentId === agentId) return;
      setKnownFor({ agentId, read: false });   // no canvas comes now; the next connection asks again
      setCollapsed(null);
      if (touchedSince() || (dockRef.current && !isCollapsibleDock(dockRef.current))) return;
      setDock(null);
      toastErrorRef.current?.("Could not load this agent's canvas.");
    };
    getCanvas(agentId)
      .then((res) => {
        if (isCancelled()) return;
        if (!res.ok) { failed(); return; }
        setKnownFor({ agentId, read: true });
        if (touchedSince()) return;
        const data = res.data;
        const spec = data && persistedToDockSpec(data.state);
        // A dock that is no canvas stays; this agent's canvas then stands behind it, folded.
        const covered = !!dockRef.current && !isCollapsibleDock(dockRef.current);
        const shown = data?.status === 'open' && !covered;
        setCollapsed(shown ? null : spec);
        if (!covered) setDock(shown ? spec : null);
      })
      .catch(failed);
  };
  useEffect(() => {
    let cancelled = false;
    if (dockRef.current?.kind === 'browser' && dockRef.current.agentId !== activeAgent.agentId) setDock(null);
    setKnownFor((was) => was?.read ? was : null);   // after a failed read nothing is known until this one answers
    loadRef.current(activeAgent.agentId, () => cancelled);
    return () => { cancelled = true; };
  }, [activeAgent.agentId, reconnectCount]);

  const setWidth = useCallback((w: number) => {
    const max = Math.max(MIN_WIDTH, window.innerWidth * 0.72);
    setWidthState(Math.min(Math.max(w, MIN_WIDTH), max));
  }, []);
  const setHeight = useCallback((h: number) => {
    // Drag cap: keep 130px at the bottom so the composer (and a sliver of chat) stay reachable.
    const max = Math.max(MIN_HEIGHT + 80, window.innerHeight - 130);
    setHeightState(Math.min(Math.max(h, MIN_HEIGHT), max));
  }, []);

  const known = activeAgent.agentKnown && knownFor?.agentId === activeAgent.agentId;
  readOnce.current ||= known;
  const value = useMemo<RightDockApi>(
    () => ({ dock: shownDock, collapsed, known, width, height, open, close, reopen, collapseRemote, setWidth, setHeight,
      watchMac: available && !following ? watchMac : undefined }),
    [shownDock, collapsed, known, width, height, open, close, reopen, collapseRemote, setWidth, setHeight, available, following, watchMac],
  );

  useEffect(() => {
    window.dojoDock = { open, close };
    return () => { delete window.dojoDock; };
  }, [open, close]);

  return <RightDockContext.Provider value={value}>{children}</RightDockContext.Provider>;
}

export function useRightDock(): RightDockApi {
  return useContext(RightDockContext) ?? FALLBACK;
}
