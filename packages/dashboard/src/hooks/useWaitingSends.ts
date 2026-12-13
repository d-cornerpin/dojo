import { useEffect, useState } from 'react';

/** Which of this agent's sends were made while the agent was busy: the page remembers
 *  them so a waiting send can be taken back until the agent goes quiet. The page's own
 *  working state is the one answer to "still working", so the set empties whenever it
 *  moves or the page switches agent. */
export function useWaitingSends(agentId: string, isWorking: boolean) {
  const [waitingIds, setWaitingIds] = useState<Set<string>>(new Set());
  useEffect(() => { setWaitingIds(new Set()); }, [agentId, isWorking]);
  const noteSent = (id: string, wasWorking: boolean) => {
    if (wasWorking) setWaitingIds((prev) => new Set(prev).add(id));
  };
  const takenBack = (id: string) => {
    setWaitingIds((prev) => { const next = new Set(prev); next.delete(id); return next; });
  };
  return { waitingIds, noteSent, takenBack };
}
