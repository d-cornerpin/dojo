import { useEffect, useState } from 'react';
import { useActiveAgent } from '../components/ActiveAgentProvider';
import { getAgents } from '../lib/api';
import { agentHue, resolveAgentHue } from '../lib/agent-hue';

/** The hue of any agent by its id: the chosen one, else its own steady one (also once it has ended). Null is the main
 *  agent, which wears the accent; undefined is not known yet. */
export function useAgentHues(): (id: string) => number | null | undefined {
  const { primaryId } = useActiveAgent();
  const [chosen, setChosen] = useState<Record<string, number> | null>(null);
  useEffect(() => {
    void getAgents().then((r) => setChosen(r.ok ? Object.fromEntries(r.data.map((a) => [a.id, resolveAgentHue(a)])) : {}));
  }, []);
  return (id) => (!chosen || !primaryId ? undefined : id === primaryId ? null : chosen[id] ?? agentHue(id));
}
