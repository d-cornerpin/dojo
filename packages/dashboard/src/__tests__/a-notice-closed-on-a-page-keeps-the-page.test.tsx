import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

vi.mock('../hooks/useWebSocket', async () => (await import('./helpers/stage-stubs')).socket);
vi.mock('../components/orb/OrbProvider', async () => (await import('./helpers/stage-stubs')).orbProvider);
vi.mock('../components/ActiveAgentProvider', async () => (await import('./helpers/stage-stubs')).activeAgent);
vi.mock('../components/RightDockProvider', async () => (await import('./helpers/stage-stubs')).dock);
vi.mock('../components/orb/DojoOrb', () => ({ DojoOrb: () => null }));
vi.mock('../components/orb/useOrbActivity', () => ({ useOrbActivity: () => {} }));
vi.mock('../components/TechniqueSessionProvider', () => ({ useTechniqueSession: () => ({ active: false }) }));
vi.mock('../components/PresenceProvider', () => ({ usePresence: () => ({ isAway: false }) }));
vi.mock('../components/ContextGauge', () => ({ ContextGauge: () => null }));

import { ToastProvider, useToast } from '../hooks/useToast';
import { Dojo3Stage } from '../components/Dojo3Stage';

const Where = () => <output data-testid="where">{useLocation().pathname}</output>;
const Fail = () => {
  const toast = useToast();
  return <button type="button" onClick={() => toast.error('Could not save.')}>fail</button>;
};

describe('a notice over an open page', () => {
  it('can be pressed and closed without closing the page', () => {
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <ToastProvider>
          <Where />
          <Dojo3Stage
            composer={null} agentName="Desk" isWorking={false} agentWorking={false} wordyMode={false}
            onToggleWordyMode={() => {}} onNewSession={() => {}} onVisit={() => {}} panel={{ content: <Fail /> }}
          >
            chat
          </Dojo3Stage>
        </ToastProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByText('fail'));
    fireEvent.pointerDown(screen.getByText('Could not save.'));
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.getByTestId('where').textContent).toBe('/settings');
  });
});
