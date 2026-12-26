// The Chat page inside App.tsx's own providers, with a hand on the agent selector.
import { Link, MemoryRouter, useLocation } from 'react-router-dom';
import { AuthProvider } from '../../hooks/useAuth';
import { Chat } from '../../pages/Chat';
import { ActivityProvider } from '../../components/ActivityProvider';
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

const Where = () => {
  const { pathname, search } = useLocation();
  return <><output data-testid="where">{pathname + search}</output>{['/', '/settings', '/activity'].map((to) => <Link key={to} to={to}>{`go ${to}`}</Link>)}</>;
};

export const chatPage = (
  <MemoryRouter>
    <AuthProvider><OrbProvider><ActivityProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider><Chat /><SwitchAgent /><Where /></TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></ActivityProvider></OrbProvider></AuthProvider>
  </MemoryRouter>
);
