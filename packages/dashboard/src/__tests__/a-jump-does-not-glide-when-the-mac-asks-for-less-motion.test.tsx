// A link to one setting, and an agent card that opens low on the page, scroll there at once when the Mac asks for
// less motion, and glide otherwise.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { AgentDetail } from '@dojo/shared';

vi.mock('../components/settings/PlatformTab', () => ({ PlatformTab: () => <div className="card"><span className="t-title">Appearance</span></div> }));
vi.mock('../components/ActiveAgentProvider', async () => (await import('./helpers/stage-stubs')).activeAgent);
vi.mock('../hooks/useWebSocket', async () => (await import('./helpers/stage-stubs')).socket);
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import { ToastProvider } from '../hooks/useToast';
import { AgentCard } from '../components/AgentCard';
import { Settings } from '../pages/Settings';

const agent = { id: 'a1', name: 'Pantry Helper', status: 'idle', config: {}, classification: 'apprentice', messageCount: 0, equippedTechniques: [] } as unknown as AgentDetail;
const scroll = vi.fn();

describe.each([[true, 'auto'], [false, 'smooth']])('less motion %s', (less, behavior) => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: less && query.includes('reduce'), addEventListener: () => {}, removeEventListener: () => {} }));
    Element.prototype.scrollIntoView = scroll;
  });

  it(`scrolls ${behavior} to a setting`, () => {
    render(<MemoryRouter initialEntries={['/settings?section=appearance']}><Settings /></MemoryRouter>);
    expect(scroll).toHaveBeenLastCalledWith({ behavior, block: 'start' });
  });

  it(`scrolls ${behavior} to an opened agent card`, () => {
    render(<ToastProvider><MemoryRouter><AgentCard agent={agent} models={[]} providerNameById={{}} onModelChanged={() => {}} open onToggle={() => {}} /></MemoryRouter></ToastProvider>);
    expect(scroll).toHaveBeenLastCalledWith({ behavior, block: 'nearest' });
  });
});
