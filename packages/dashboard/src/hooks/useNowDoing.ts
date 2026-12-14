import { useEffect, useState } from 'react';
import { classifyTool } from '@dojo/shared';
import { useWebSocket } from './useWebSocket';
import { toolFriendlyLabel } from '../lib/tool-display';

// One live answer to "what is this agent doing right now": the latest tool label for this agent
// (bookkeeping tools hidden). A status frame that is not working, or is stopping, clears it.

export function useNowDoing(agentId: string): string | null {
  const [line, setLine] = useState<string | null>(null);
  const { subscribe } = useWebSocket();

  useEffect(() => {
    setLine(null); // a new agent means its own line, not the previous agent's
    const unsubTool = subscribe('chat:tool_call', (event) => {
      if (event.type !== 'chat:tool_call') return;
      if (event.agentId !== agentId) return;
      if (classifyTool(event.tool, event.args) === 'bookkeeping') return;
      setLine(`Latest step: ${toolFriendlyLabel(event.tool)}`);
    });
    const unsubStatus = subscribe('agent:status', (event) => {
      if (event.type !== 'agent:status') return;
      if (event.agentId !== agentId) return;
      if (event.status !== 'working' || event.stopping === true) setLine(null);
    });
    return () => { unsubTool(); unsubStatus(); };
  }, [agentId, subscribe]);

  return line;
}
