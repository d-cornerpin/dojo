import { useEffect, useRef, useState } from 'react';
import type { WsEvent } from '@dojo/shared';
import * as api from '../lib/api';
import { useWebSocket } from './useWebSocket';

// Which answers have helper threads behind them: loaded on agent change and on every idle frame for it; a stale load is dropped, a failed one keeps what was.
export function useAnswerThreads(agentId: string): Map<string, string[]> {
  const [threads, setThreads] = useState<Map<string, string[]>>(new Map());
  const { subscribe } = useWebSocket();
  // The subscribe identity is not assumed stable; the load must not loop on it.
  const subscribeRef = useRef(subscribe);
  subscribeRef.current = subscribe;
  const ticket = useRef(0);
  useEffect(() => {
    setThreads(new Map());
    const load = async () => {
      const mine = ++ticket.current;
      const result = await api.getAnswerThreads(agentId);
      if (mine !== ticket.current || !result.ok) return;
      setThreads(new Map(result.data.map((r) => [r.messageId, r.threadIds])));
    };
    void load();
    return subscribeRef.current('agent:status', (event: WsEvent) => {
      const e = event as { agentId: string; status: string };
      if (e.agentId === agentId && e.status === 'idle') void load();
    });
  }, [agentId]);
  return threads;
}
