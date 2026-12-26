import { beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { Dojo3Stage } from '../../components/Dojo3Stage';
import { Dojo3Composer } from '../../components/Dojo3Composer';
import { OrbProvider } from '../../components/orb/OrbProvider';
import { ToastProvider } from '../../hooks/useToast';
import { ActivityProvider } from '../../components/ActivityProvider';

const stub = vi.hoisted(() => ({
  roster: vi.fn(), reopen: vi.fn(), collapsed: false,
  select: vi.fn(), summary: vi.fn(), reconnects: 0, heard: {} as Record<string, () => void>, close: vi.fn(), reset: vi.fn(), toggle: vi.fn(), send: vi.fn(),
  subscribe: (type: string, heard: () => void) => { stub.heard[type] = heard; return () => {}; }, dock: false, training: false, save: vi.fn(),
}));
vi.mock('../../hooks/useVoiceMode', () => ({ useVoiceMode: () => ({ enabled: false, state: 'idle' }) }));
vi.mock('../../hooks/useWebSocket', () => ({ useWebSocket: () => ({ subscribe: stub.subscribe, reconnectCount: stub.reconnects }) }));
vi.mock('../../lib/api', () => ({
  getAgents: stub.roster, getSetting: async () => ({ ok: false }), setSetting: stub.save, getActivitySummary: stub.summary,
}));
vi.mock('../../components/ActiveAgentProvider', () => ({ useActiveAgent: () => ({
  isPrimary: false, agentName: 'Helper', primaryId: 'main', primaryName: 'Desk', selectAgent: stub.select, agentId: 'helper', activeHue: 0,
}) }));
vi.mock('../../components/TechniqueSessionProvider', () => ({ useTechniqueSession: () => ({ active: stub.training }) }));
vi.mock('../../components/PresenceProvider', () => ({ usePresence: () => ({ isAway: false }) }));
vi.mock('../../components/orb/useOrbActivity', () => ({ useOrbActivity: () => {} }));
vi.mock('../../components/ContextGauge', () => ({ ContextGauge: () => null }));
vi.mock('../../components/RightDock', () => ({ RightDock: () => <div>Canvas</div> }));
vi.mock('../../components/RightDockProvider', () => ({
  useRightDock: () => ({ collapsed: stub.collapsed ? { title: 'Minutes' } : null, reopen: stub.reopen, dock: stub.training ? { kind: 'panel' } : stub.dock ? { kind: 'canvas' } : null, close: stub.close }),
  isMediaDock: () => !stub.training,
}));

function Fixture() {
  const { pathname, search } = useLocation();
  return <Dojo3Stage agentName="Helper" agentWorking={false} isWorking={false}
    wordyMode={false} onToggleWordyMode={stub.toggle} onNewSession={stub.reset} onVisit={() => {}}
    panel={pathname === '/' || stub.training ? null : { content: <span>{pathname + search}</span> }}
    composer={<Dojo3Composer agentId="helper" onSend={stub.send} />}>
    <div className="dojo3-chat-scroll">History {pathname}</div>
  </Dojo3Stage>;
}
function show(path = '/') {
  return render(<MemoryRouter initialEntries={[path]}><ToastProvider>
    <OrbProvider><ActivityProvider><Fixture /></ActivityProvider></OrbProvider>
  </ToastProvider></MemoryRouter>);
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const menu = () => screen.getByRole('navigation', { name: 'Dojo controls' });

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  stub.dock = false;
  stub.collapsed = false;
  stub.training = false;
  stub.reconnects = 0;
  stub.summary.mockResolvedValue({ ok: false });
  stub.save.mockResolvedValue({ ok: true });
  document.documentElement.dataset.theme = 'midnight';
});


export { button, menu, stub, show };
