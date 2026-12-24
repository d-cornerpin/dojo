// On the Agents page a card is as wide in a squad of two as in a squad of three.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../lib/api', async () => (await import('./helpers/api-stub')).apiStub(await vi.importActual('../lib/api')));
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ subscribe: () => () => undefined, reconnectCount: 0 }) }));

import * as api from '../lib/api';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { AuthProvider } from '../hooks/useAuth';
import { ToastProvider } from '../hooks/useToast';
import { Agents } from '../pages/Agents';

const agent = (name: string, groupId: string | null) => ({
  id: name, name, groupId, modelId: 'auto', status: 'idle', config: {}, agentType: 'standard', classification: 'ronin',
  createdAt: '', updatedAt: '', model: null, messageCount: 0, uptime: 0, permissions: null, toolsPolicy: null, equippedTechniques: [],
});
const columnsOf = (name: string): string => screen.getByText(name).closest<HTMLElement>('.cards')!.style.gridTemplateColumns;

describe('the squads of the Agents page', () => {
  it('share the columns of the largest one', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
    vi.mocked(api.getSetting).mockResolvedValue({ ok: true, data: { value: '' } } as never);
    vi.mocked(api.getGroups).mockResolvedValue({ ok: true, data: [{ id: 'g', name: 'Two' }] } as never);
    vi.mocked(api.getAgents).mockResolvedValue({ ok: true, data: [agent('Ash', 'g'), agent('Birch', 'g'), agent('Cedar', null), agent('Elm', null), agent('Fir', null)] } as never);
    render(<MemoryRouter><ToastProvider><AuthProvider><ActiveAgentProvider><Agents /></ActiveAgentProvider></AuthProvider></ToastProvider></MemoryRouter>);
    await screen.findByText('Ash');
    expect(columnsOf('Ash')).toBe('repeat(3, minmax(0, 1fr))');
    expect(columnsOf('Cedar')).toBe(columnsOf('Ash'));
  });
});
