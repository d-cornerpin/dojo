import { useEffect, useRef, useState } from 'react';
import type { WsEvent } from '@dojo/shared';
import { useWebSocket } from './useWebSocket';

/** Which of this agent's sends were made while the agent was busy: the page remembers
 *  them so a waiting send can be taken back until the server says a turn took it up, or the
 *  agent goes quiet. The page's own working state is the one answer to "still working", so the
 *  set empties whenever it moves or the page switches agent. */
export function useWaitingSends(agentId: string, isWorking: boolean) {
  const [waitingIds, setWaitingIds] = useState<Set<string>>(new Set());
  const takenUp = useRef(new Set<string>());   // the server can say so before the send's own answer is back
  const { subscribe } = useWebSocket();
  useEffect(() => { setWaitingIds(new Set()); }, [agentId, isWorking]);
  useEffect(() => subscribe('chat:taken_up', (event: WsEvent) => {
    for (const id of (event as { messageIds: string[] }).messageIds) { takenUp.current.add(id); takenBack(id); }
  }), [subscribe]);
  const noteSent = (id: string, wasWorking: boolean) => {
    if (wasWorking && !takenUp.current.has(id)) setWaitingIds((prev) => new Set(prev).add(id));
  };
  const takenBack = (id: string) => {
    setWaitingIds((prev) => { const next = new Set(prev); next.delete(id); return next; });
  };
  return { waitingIds, noteSent, takenBack };
}
