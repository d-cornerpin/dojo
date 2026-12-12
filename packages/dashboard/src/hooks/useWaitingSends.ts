import { useEffect, useRef, useState } from 'react';
import type { WsEvent } from '@dojo/shared';
import { useWebSocket } from './useWebSocket';

/** Which of this agent's sends were made while the agent was busy: the page remembers
 *  them so a waiting send can be taken back until the agent goes quiet. */
export function useWaitingSends(agentId: string): {
  waitingIds: Set<string>;
  noteSent: (id: string, wasWorking: boolean) => void;
  takenBack: (id: string) => void;
} {
  const [waitingIds, setWaitingIds] = useState<Set<string>>(new Set());
  const { subscribe } = useWebSocket();
  // A test stand-in may hand out a new subscribe identity per render; the wiring must not re-subscribe on it.
  const subscribeRef = useRef(subscribe);
  subscribeRef.current = subscribe;
  useEffect(() => {
    setWaitingIds(new Set());
    return subscribeRef.current('agent:status', (event: WsEvent) => {
      const e = event as { agentId: string; status?: string; stopping?: boolean };
      if (e.agentId !== agentId) return;
      // The statuses that end work: the waiting send has reached the agent, or it will not be acted on.
      if (e.status === 'idle' || e.status === 'error' || e.status === 'paused' || e.stopping === true) setWaitingIds(new Set());
    });
  }, [agentId]);
  const noteSent = (id: string, wasWorking: boolean) => {
    if (wasWorking) setWaitingIds((prev) => new Set(prev).add(id));
  };
  const takenBack = (id: string) => {
    setWaitingIds((prev) => { const next = new Set(prev); next.delete(id); return next; });
  };
  return { waitingIds, noteSent, takenBack };
}