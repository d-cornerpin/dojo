import { Routes, Route, Navigate, useNavigate, useLocation, Outlet } from 'react-router-dom';
import { useEffect, useState, useRef, useCallback } from 'react';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { WebSocketProvider, useWebSocket } from './hooks/useWebSocket';
import { useFollowTheme } from './lib/theme';
import { ToastProvider, useToast } from './hooks/useToast';
import { PLATFORM_SENDER, type WsEvent, type ChatErrorEvent } from '@dojo/shared';
import { Login } from './pages/Login';
import { Setup } from './pages/Setup';
import { Chat } from './pages/Chat';
import { InterAgentLane } from './pages/InterAgentLane';
import { Agents } from './pages/Agents';
import { AgentConfigPanel } from './pages/AgentConfigPanel';
import { Tracker } from './pages/Tracker';
import { Files } from './pages/Files';
import { Activity } from './pages/Activity';
import { Techniques } from './pages/Techniques';
import { TechniqueDetail } from './pages/TechniqueDetail';
import { TechniqueSessionRoute } from './pages/TechniqueSessionRoute';
import { Memory } from './pages/Memory';
import { Health } from './pages/Health';
import { Settings } from './pages/Settings';
import { Costs } from './pages/Costs';
import * as api from './lib/api';
import { PostMigrationBanner } from './components/PostMigrationBanner';
import { ReportPreviewCard } from './components/ReportPreviewCard';
import { OrbProvider } from './components/orb/OrbProvider';
import { ActiveAgentProvider } from './components/ActiveAgentProvider';
import { ActivityProvider } from './components/ActivityProvider';
import { RightDockProvider } from './components/RightDockProvider';
import { TechniqueSessionProvider } from './components/TechniqueSessionProvider';
import { Dots, Loading, Tip } from './components/ui';


const RequireAuth = () => {
  const { isAuthenticated, isLoading, isWaiting } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="flex flex-col items-center">
          <Loading />
          {isWaiting && <p className="t-body text-ink-2">Waiting for your Dojo</p>}
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to={api.loginAddress(location)} replace />;
  }

  return <Outlet />;
};


const SetupGate = () => {
  const { isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (!isAuthenticated) return;
    const check = async () => {
      const result = await api.getSetupStatus();
      if (result.ok && result.data.isFirstRun) {
        navigate('/setup', { replace: true });
      }
      setChecked(true);
    };
    check();
  }, [isAuthenticated, navigate]);

  if (!checked) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loading />
      </div>
    );
  }

  return <Outlet />;
};

// Mounts only after authentication (so the token exists) and persists across
// navigation, so one WebSocket connection serves every page.

const WebSocketShell = () => {
  return (
    <WebSocketProvider>
      <Outlet />
    </WebSocketProvider>
  );
};


// Shared chrome for every authenticated surface: the toast system.
const DashboardChrome = () => {
  useFollowTheme();
  return (
    // One toast queue, drawn by the dojo3 stage's orb-anchored cards (Dojo3Notifications).
    <ToastProvider>
      <SystemRestartOverlay />
      <Outlet />
    </ToastProvider>
  );
};

// What every connected device does about the server going away and coming back: a cover for an announced
// restart, a notice for an outage nobody announced, and a reload for a page older than the server.
export const SystemRestartOverlay = () => {
  const { subscribe, connectionStatus } = useWebSocket();
  const { addActionToast, removeToastByKey } = useToast();
  const [restarting, setRestarting] = useState(false);
  const pageVersion = useRef<string | null>(null);
  const connected = connectionStatus === 'connected';

  useEffect(() => {
    if (!connected) return;
    void api.getVersion().then((r) => {
      if (!r.ok) return;
      pageVersion.current ??= r.data.version;
      if (r.data.version !== pageVersion.current) window.location.reload();
    });
  }, [connected]);

  useEffect(() => {
    if (connected || restarting) return;
    const t = setTimeout(() => addActionToast({
      message: 'The Dojo cannot be reached. This page reconnects by itself.', dedupeKey: 'unreachable', needsAction: false,
    }), 10_000);
    return () => { clearTimeout(t); removeToastByKey('unreachable'); };
  }, [connected, restarting, addActionToast, removeToastByKey]);

  // We must not clear on the FIRST 'connected': the socket is still up when the marker arrives.
  // Only clear once the socket has dropped and come back.
  const sawDropRef = useRef(false);

  useEffect(() => {
    const unsub = subscribe('system:restart', (event: WsEvent) => {
      if (event.type !== 'system:restart') return;
      sawDropRef.current = false;
      setRestarting(true);
    });
    return unsub;
  }, [subscribe]);

  useEffect(() => {
    if (!restarting) return;
    if (connectionStatus !== 'connected') {
      sawDropRef.current = true; // socket dropped during the restart gap
      return;
    }
    if (sawDropRef.current) {
      // Reconnected, so let the fresh server settle a beat, then reveal the app.
      const t = setTimeout(() => { setRestarting(false); sawDropRef.current = false; }, 600);
      return () => clearTimeout(t);
    }
  }, [restarting, connectionStatus]);

  // Safety net: clear the overlay if a reconnect never lands (dev server
  // killed for good). The socket layer already redirects to /login on
  // repeated failures; this is the backstop.
  useEffect(() => {
    if (!restarting) return;
    const t = setTimeout(() => setRestarting(false), 60_000);
    return () => clearTimeout(t);
  }, [restarting]);

  if (!restarting) return null;

  return (
    <div className="dialog restart-cover z-[9999]" role="status">
      <div className="dialog__panel flex flex-col items-center gap-3">
        <Dots />
        <div className="t-field text-ink">Restarting…</div>
      </div>
    </div>
  );
};

// Persistent dojo3 shell: one Chat (stage + orb) stays mounted across all
// panel routes, so navigation swaps only panel content, never the orb.
const Dojo3Shell = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const isHome = location.pathname === '/';
  // Technique build/edit mount no panel: the chat becomes the trainer
  // conversation, the Mat docks right, and their <Outlet /> runs the session
  // controller outside the panel slot.
  const isTechniqueBuild = /^\/techniques\/(new|[^/]+\/edit)$/.test(location.pathname);
  const showPanel = !isHome && !isTechniqueBuild;
  return (
    <OrbProvider>
      <ActivityProvider>
        <ActiveAgentProvider>
          <RightDockProvider>
            <TechniqueSessionProvider>
              <GlobalAlerts />
              <NavigationHandler />
              {/* A card above the stage takes its room from the stage, so the message box never leaves the window. */}
              <div className="h-dvh flex flex-col">
                <PostMigrationBanner />
                <div className="flex-1 min-h-0 w-full overflow-hidden relative z-[1]">
                  <Chat panel={showPanel ? { content: <Outlet /> } : null} report={<ReportPreviewCard openChat={() => navigate('/')} />} />
                  {isTechniqueBuild && <Outlet />}
                </div>
              </div>
            </TechniqueSessionProvider>
          </RightDockProvider>
        </ActiveAgentProvider>
      </ActivityProvider>
    </OrbProvider>
  );
};



const AppRoutes = () => {
  return (
    <Routes>
      {/* Public */}
      <Route path="/login" element={<Login />} />

      {/* Authenticated */}
      <Route element={<RequireAuth />}>
        {/* Setup (no sidebar, no WS needed) */}
        <Route path="/setup" element={<Setup />} />

        {/* Dashboard, WebSocket wraps all pages, single mount */}
        <Route element={<WebSocketShell />}>
          <Route element={<SetupGate />}>
            <Route element={<DashboardChrome />}>
              {/* Persistent orb stage; routed pages become panel content */}
              <Route element={<Dojo3Shell />}>
                <Route index element={null} />
                <Route path="interagent" element={<InterAgentLane />} />
                <Route path="agents" element={<Agents />} />
                <Route path="agents/:id" element={<AgentConfigPanel />} />
                <Route path="techniques" element={<Techniques />} />
                <Route path="tracker" element={<Tracker />} />
                <Route path="files" element={<Files />} />
                <Route path="activity" element={<Activity />} />
                <Route path="memory" element={<Memory />} />
                <Route path="costs" element={<Costs />} />
                <Route path="health" element={<Health />} />
                <Route path="settings" element={<Settings />} />
                {/* Technique build/edit run inside the persistent shell: the
                    chat becomes the trainer conversation and the Mat docks
                    right. The controller renders null (see Dojo3Shell). */}
                <Route path="techniques/new" element={<TechniqueSessionRoute />} />
                <Route path="techniques/:id/edit" element={<TechniqueSessionRoute />} />
                {/* Technique detail renders as a dojo3 panel like every other
                    page (it self-headers via .phead). The more specific
                    new/edit routes above out-rank this :id match. */}
                <Route path="techniques/:id" element={<TechniqueDetail />} />
              </Route>
            </Route>
          </Route>
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
};


export const GlobalAlerts = () => {
  const { subscribe, connectionStatus } = useWebSocket();
  const toast = useToast();
  const { addActionToast, removeToastByKey } = toast;

  // Cards a live event or the X has spoken for since the standing list was last asked for.
  const touched = useRef(new Set<string>());
  // Owner notices reach this tab as platform-spoken `chat:error` frames and stay
  // sticky until dismissed (the X tells the server). On every connect the server's
  // standing cards are re-fetched, so a card outlives a page reload; an `info`
  // frame is an all-clear that removes the card it names.
  // cardKey groups one condition's changing words into one card: the end frame and
  // the X find it by key, whatever its words became.
  // A card declares its class: `action` (absent means action) stays sticky and keeps
  // the orb's red alert; `informational` is a self-expiring toast with nothing to dismiss server-side.
  const showOwnerCard = useCallback((words: string, critical: boolean, cardKey?: string, cardClass?: 'action' | 'informational') => {
    const dedupeKey = `owner-alert:${cardKey ?? words}`;
    if (cardClass === 'informational') {
      return addActionToast({ message: words, dedupeKey, level: 'info', needsAction: false });
    }
    return addActionToast({
      message: words, dedupeKey, level: critical ? 'error' : 'warning',
      onDismiss: () => {
        touched.current.add(dedupeKey);
        void api.request('/config/owner-notices/dismiss', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cardKey }),
        });
      },
    });
  }, [addActionToast]);

  // Reconcile on-screen owner cards against what the server says still stands: a tab
  // that missed a card's end frame while away must drop it. The list carries action
  // cards only; an informational toast leaves by itself.
  const onScreen = useRef(toast.toasts);
  onScreen.current = toast.toasts;
  useEffect(() => {
    if (connectionStatus !== 'connected') return;
    let current = true;
    touched.current.clear();
    void api.request<Array<{ words: string; severity: string; cardKey?: string; cardClass?: 'action' | 'informational' }>>('/config/owner-notices').then((r) => {
      if (!current || !r.ok || !Array.isArray(r.data)) return;
      const standing = new Set(r.data.map((c) => `owner-alert:${c.cardKey ?? c.words}`));
      for (const t of onScreen.current) {
        const key = t.dedupeKey;
        if (key?.startsWith('owner-alert:') && !standing.has(key) && !touched.current.has(key)) removeToastByKey(key);
      }
      for (const c of r.data) {
        const key = `owner-alert:${c.cardKey ?? c.words}`;
        if (touched.current.has(key)) continue;   // the list is older than what was heard since
        if (onScreen.current.some((t) => t.dedupeKey === key && t.message === c.words)) continue;   // already shown: no second startle
        showOwnerCard(c.words, c.severity === 'critical', c.cardKey, c.cardClass);
      }
    });
    return () => { current = false; };
  }, [connectionStatus, showOwnerCard, removeToastByKey]);

  useEffect(() => {
    const unsub = subscribe('chat:error', (event: WsEvent) => {
      const e = event as ChatErrorEvent;
      if (e.agentId !== PLATFORM_SENDER) return;
      touched.current.add(`owner-alert:${e.cardKey ?? e.error}`);
      if (e.severity === 'info') removeToastByKey(`owner-alert:${e.cardKey ?? e.error}`);
      else showOwnerCard(e.error, e.severity === 'error', e.cardKey, e.cardClass);
    });

    const unsub2 = subscribe('resource:warning', (event: WsEvent) => {
      const e = event as { type: string; data: { freeMb: number; totalMb: number } };
      toast.warning(`Low memory: ${(e.data.freeMb / 1024).toFixed(1)}GB free`);
    });

    // System dep installed at server startup (typically post-update).
    // Lets the user know a brew package was just added so they don't get
    // a surprise "feature X works now" or have to read server logs.
    const unsub3 = subscribe('system:dep_installed', (event: WsEvent) => {
      const e = event as { type: string; data: { pkg: string } };
      toast.success(`System dependency installed: ${e.data.pkg}`);
    });


    return () => { unsub(); unsub2(); unsub3(); };
  }, [subscribe, toast, showOwnerCard, removeToastByKey]);

  return null; // rendering is handled by Dojo3Notifications
};

// The server emits ui:navigate (from the dashboard_navigate / open_settings tools); this
// is its only consumer. It mounts inside Dojo3Shell so it has both the router
// (useNavigate) and the WebSocket context.
const NavigationHandler = () => {
  const { subscribe } = useWebSocket();
  const navigate = useNavigate();

  useEffect(() => {
    const unsub = subscribe('ui:navigate', (event: WsEvent) => {
      if (event.type !== 'ui:navigate') return;
      const { path, tab, section } = event.data;
      if (path === '/settings' && tab) {
        const q = new URLSearchParams({ tab });
        if (section) q.set('section', section);
        navigate(`/settings?${q.toString()}`);
      } else if (typeof path === 'string' && path.startsWith('/')) {
        navigate(path);
      }
    });
    return unsub;
  }, [subscribe, navigate]);

  return null;
};

export const App = () => {
  return (
    <AuthProvider>
      <Tip />
      <AppRoutes />
    </AuthProvider>
  );
};
