// The Chat page inside App.tsx's own providers, with a hand on the agent selector.
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../../hooks/useAuth';
import { Chat } from '../../pages/Chat';
import { ActiveAgentProvider, useActiveAgent } from '../../components/ActiveAgentProvider';
import { RightDockProvider } from '../../components/RightDockProvider';
import { TechniqueSessionProvider } from '../../components/TechniqueSessionProvider';
import { OrbProvider } from '../../components/orb/OrbProvider';

function SwitchAgent() {
  const { selectAgent } = useActiveAgent();
  return (
    <>
      <button onClick={() => selectAgent({ id: 'agent-two', name: 'Second agent' })}>switch-agent</button>
      <button onClick={() => selectAgent(null)}>switch-back</button>
    </>
  );
}

export const chatPage = (
  <MemoryRouter>
    <AuthProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider><Chat /><SwitchAgent /></TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></AuthProvider>
  </MemoryRouter>
);
