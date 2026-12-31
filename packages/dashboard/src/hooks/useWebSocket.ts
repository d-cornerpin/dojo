import { createContext, useContext, useEffect, useRef, useCallback, useState, type ReactNode } from 'react';
import React from 'react';
import type { ScreenWorkEvent, WsEvent } from '@dojo/shared';
import { getToken, clearToken, loginAddress } from '../lib/api';
import { noteVoiceInstallFailure } from '../lib/voice-install-failures';

// ════════════════════════════════════════
// WebSocket Hook
// Heartbeat, auto-reconnect with backoff,
// connection status, StrictMode safe
// ════════════════════════════════════════

type EventCallback = (event: WsEvent) => void;
export type ConnectionStatus = 'connected' | 'connecting' | 'disconnected';

interface WebSocketContextValue {
  subscribe: (eventType: string, callback: EventCallback) => () => void;
  isConnected: () => boolean;
  connectionStatus: ConnectionStatus;
  /**
   * The one shared reconnect signal. Starts at 0 and goes up by one each time the socket is
   * open again after having been open before in this page life (the first connect is not a
   * reconnect). Frames sent during the gap are gone, so a page that keeps state from live
   * frames re-asks for its current view when this changes.
   */
  reconnectCount: number;
  screenWork: ScreenWorkEvent | null;
}

const WebSocketContext = createContext<WebSocketContextValue | null>(null);

// ── Constants ──

const HEARTBEAT_TIMEOUT_MS = 45_000;    // If no ping received in 45s, assume dead
const INITIAL_RECONNECT_MS = 1_000;     // Start reconnect at 1s
const MAX_RECONNECT_MS = 30_000;        // Cap at 30s
const BACKOFF_MULTIPLIER = 2;

export const WebSocketProvider = ({ children }: { children: ReactNode }) => {
  const wsRef = useRef<WebSocket | null>(null);
  const subscribersRef = useRef<Map<string, Set<EventCallback>>>(new Map());
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dismountedRef = useRef(false);
  const reconnectDelayRef = useRef(INITIAL_RECONNECT_MS);
  const [status, setStatus] = useState<ConnectionStatus>('disconnected');
  const [reconnectCount, setReconnectCount] = useState(0);
  const hasConnectedRef = useRef(false);
  const [screenWork, setScreenWork] = useState<ScreenWorkEvent | null>(null);

  // ── Heartbeat ──

  const resetHeartbeatTimer = useCallback(() => {
    if (heartbeatTimeoutRef.current) {
      clearTimeout(heartbeatTimeoutRef.current);
    }
    heartbeatTimeoutRef.current = setTimeout(() => {
      // No ping received, so the connection is dead
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.close(4000, 'Heartbeat timeout');
      }
    }, HEARTBEAT_TIMEOUT_MS);
  }, []);

  // ── Connect ──

  const connect = useCallback(() => {
    if (dismountedRef.current) return;

    // The session cookie signs the socket in; a stored token is only read for its expiry.
    try {
      const payload = JSON.parse(atob(getToken()?.split('.')[1] ?? ''));
      if (payload.exp && payload.exp * 1000 < Date.now()) {
        clearToken();
        window.location.href = loginAddress();
        return;
      }
    } catch { /* no token, or one that cannot be read: connect and let the server judge */ }

    // Clean up existing connection
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
    if (wsRef.current) {
      const oldWs = wsRef.current;
      oldWs.onmessage = null;
      oldWs.onclose = null;
      oldWs.onerror = null;
      if (oldWs.readyState === WebSocket.OPEN) {
        oldWs.close();
      } else if (oldWs.readyState === WebSocket.CONNECTING) {
        // StrictMode safety: don't close a CONNECTING socket directly
        oldWs.onopen = () => { try { oldWs.close(); } catch { /* ignore */ } };
      }
      wsRef.current = null;
    }

    setScreenWork(null);
    setStatus('connecting');

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = window.location.host;
    const wsUrl = `${protocol}//${host}/api/ws`;

    try {
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (dismountedRef.current) { ws.close(); return; }
        setStatus('connected');
        if (hasConnectedRef.current) setReconnectCount((n) => n + 1);
        hasConnectedRef.current = true;
        reconnectDelayRef.current = INITIAL_RECONNECT_MS;
        resetHeartbeatTimer();
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);

          // Handle server pings: respond with pong
          if (data.type === 'ping') {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'pong' }));
            }
            resetHeartbeatTimer();
            return;
          }

          // Each subscriber runs on its own: one that throws is logged and the rest still get the event.
          const wsEvent = data as WsEvent;
          // The initial frame can arrive before the room mounts. A late end belongs to its run only.
          if (wsEvent.type === 'screen:work') {
            setScreenWork(old => wsEvent.active ? wsEvent : old?.runId === wsEvent.runId ? null : old);
          }
          // Noted here so a waiting voice install ends even when no screen is listening.
          if (wsEvent.type === 'voice:model_install_error') {
            noteVoiceInstallFailure(wsEvent.data.kind, wsEvent.data.modelId, wsEvent.data.error);
          }
          const deliver = (cb: EventCallback) => {
            try { cb(wsEvent); } catch (err) { console.error('[useWebSocket] a subscriber threw during dispatch', err); }
          };
          subscribersRef.current.get(wsEvent.type)?.forEach(deliver);
          subscribersRef.current.get('*')?.forEach(deliver);
        } catch (err) {
          // A non-JSON frame or a failed ping reply lands here; it is logged and must not kill the socket.
          console.error('[useWebSocket] dropped a WS message during dispatch', err);
        }
      };

      ws.onclose = (event) => {
        setScreenWork(null);
        wsRef.current = null;
        if (heartbeatTimeoutRef.current) {
          clearTimeout(heartbeatTimeoutRef.current);
          heartbeatTimeoutRef.current = null;
        }

        // If server rejected due to invalid/expired token, redirect to login
        if (event.code === 1008) {
          setStatus('disconnected');
          clearToken();
          window.location.href = loginAddress();
          return;
        }

        // Only 1008 above and connect()'s expiry check prove a bad token; a down server just closes, so keep retrying.
        if (!dismountedRef.current) {
          setStatus('disconnected');
          // Reconnect with exponential backoff
          const delay = reconnectDelayRef.current;
          reconnectDelayRef.current = Math.min(delay * BACKOFF_MULTIPLIER, MAX_RECONNECT_MS);
          reconnectTimeoutRef.current = setTimeout(connect, delay);
        }
      };

      ws.onerror = () => {
        // onerror is always followed by onclose, so let onclose handle reconnection
        // Don't call ws.close() here, it will trigger onclose
      };
    } catch {
      setStatus('disconnected');
      if (!dismountedRef.current) {
        const delay = reconnectDelayRef.current;
        reconnectDelayRef.current = Math.min(delay * BACKOFF_MULTIPLIER, MAX_RECONNECT_MS);
        reconnectTimeoutRef.current = setTimeout(connect, delay);
      }
    }
  }, [resetHeartbeatTimer]);

  // ── Subscribe ──

  const subscribe = useCallback(
    (eventType: string, callback: EventCallback): (() => void) => {
      if (!subscribersRef.current.has(eventType)) {
        subscribersRef.current.set(eventType, new Set());
      }
      subscribersRef.current.get(eventType)!.add(callback);

      return () => {
        const set = subscribersRef.current.get(eventType);
        if (set) {
          set.delete(callback);
          if (set.size === 0) {
            subscribersRef.current.delete(eventType);
          }
        }
      };
    },
    [],
  );

  const isConnected = useCallback(() => {
    return wsRef.current?.readyState === WebSocket.OPEN;
  }, []);

  // ── Lifecycle ──

  useEffect(() => {
    dismountedRef.current = false;
    connect();

    // Back on the network or back on screen: try now rather than at the end of a long wait.
    const retryNow = () => {
      if (document.hidden || wsRef.current?.readyState === WebSocket.OPEN) return;
      reconnectDelayRef.current = INITIAL_RECONNECT_MS;
      connect();
    };
    window.addEventListener('online', retryNow);
    document.addEventListener('visibilitychange', retryNow);

    return () => {
      dismountedRef.current = true;
      window.removeEventListener('online', retryNow);
      document.removeEventListener('visibilitychange', retryNow);
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }
      if (heartbeatTimeoutRef.current) {
        clearTimeout(heartbeatTimeoutRef.current);
        heartbeatTimeoutRef.current = null;
      }
      if (wsRef.current) {
        const oldWs = wsRef.current;
        oldWs.onmessage = null;
        oldWs.onclose = null;
        oldWs.onerror = null;
        if (oldWs.readyState === WebSocket.OPEN) {
          oldWs.close();
        } else if (oldWs.readyState === WebSocket.CONNECTING) {
          oldWs.onopen = () => { try { oldWs.close(); } catch { /* ignore */ } };
        }
        wsRef.current = null;
      }
    };
  }, [connect]);

  return React.createElement(
    WebSocketContext.Provider,
    { value: { subscribe, isConnected, connectionStatus: status, reconnectCount, screenWork } },
    children,
  );
};

export const useWebSocket = (): WebSocketContextValue => {
  const context = useContext(WebSocketContext);
  if (!context) {
    throw new Error('useWebSocket must be used within a WebSocketProvider');
  }
  return context;
};
