// A model the server marks too small for agents shows in an agent's model picker as unavailable, with the
// reason, and cannot be chosen; a big enough model stays a normal choice. The server is a scripted `api`.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import type { AgentDetail } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const t = fakeToast();
  return { useToast: () => t.value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { PrimaryAgentStep } from '../pages/Setup';
import { DreamingTab } from '../components/settings/DreamingTab';
import { ModelsTab } from '../components/settings/ModelsTab';
import { AgentCard } from '../components/AgentCard';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { AuthProvider } from '../hooks/useAuth';
import { allByTip, byTip } from './helpers/by-tip';

const model = (id: string, tooSmall: boolean) =>
  ({ id, name: id, apiModelId: id, providerId: 'p', capabilities: ['chat'], isEnabled: true, inputCostPerM: 1, outputCostPerM: 1, notForAgents: tooSmall ? 'too small for an agent' : null }) as never;
const cardAgent = (over: Partial<AgentDetail> = {}): AgentDetail => ({
  id: 'a1', name: 'Kite', modelId: 'auto', status: 'idle', config: { orbHue: 172 }, agentType: 'standard', classification: 'ronin',
  createdAt: '', updatedAt: '', model: null, messageCount: 0, uptime: 0, permissions: null, toolsPolicy: null, equippedTechniques: [],
  ...over,
} as unknown as AgentDetail);

beforeEach(() => {
  vi.mocked(api.getModels).mockResolvedValue({ ok: true, data: [model('tiny-8k', true), model('roomy-200k', false)] } as never);
  vi.mocked(api.getSetting).mockResolvedValue({ ok: true, data: { value: '' } } as never);
  vi.mocked(api.getDreamingConfig).mockResolvedValue({ ok: true, data: { modelId: '', dreamTime: '03:00', dreamMode: 'full' } } as never);
  vi.mocked(api.getLatestDream).mockResolvedValue({ ok: true, data: null } as never);
});

const optionsNamed = (name: RegExp): HTMLOptionElement[] => screen.getAllByRole('option', { name }) as HTMLOptionElement[];

describe('a model too small for agents cannot be picked', () => {
  it('the setup primary-agent step lists it as too small and disabled, and defaults to the big one', async () => {
    render(<PrimaryAgentStep />);
    await waitFor(() => expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('roomy-200k'));
    expect(optionsNamed(/tiny-8k.*\(too small for an agent\)/).every((o) => o.disabled)).toBe(true);
    expect(optionsNamed(/roomy-200k/).every((o) => !o.disabled && !/too small/.test(o.textContent ?? ''))).toBe(true);
  });

  it('the Dreaming tab and its Healer card do the same', async () => {
    render(<DreamingTab />);
    await waitFor(() => expect(optionsNamed(/tiny-8k/).length).toBeGreaterThanOrEqual(2));
    expect(optionsNamed(/tiny-8k/).every((o) => o.disabled && /too small for an agent/.test(o.textContent ?? ''))).toBe(true);
  });

  it('the Models tab\'s "no model assigned" picker does the same', async () => {
    render(<ModelsTab />);
    await waitFor(() => expect(optionsNamed(/tiny-8k/)).toHaveLength(1));
    expect(optionsNamed(/tiny-8k.*\(too small for an agent\)/)[0].disabled).toBe(true);
  });

  it('an agent card greys by its own agent: the helper card picks a 32K model a main card cannot', async () => {
    const tiny32k = [{ id: 'mid-40k', name: 'mid-40k', apiModelId: 'mid-40k', providerId: 'p', capabilities: ['chat'], isEnabled: true, inputCostPerM: 1, outputCostPerM: 1, notForAgents: 'too small for an agent', notForHelpers: null } as never];
    render(
      <MemoryRouter><AuthProvider><ActiveAgentProvider>
        <AgentCard agent={cardAgent({ id: 'h1', isHelper: true })} models={tiny32k} providerNameById={{}} onModelChanged={() => undefined} index={0} />
        <AgentCard agent={cardAgent({ id: 'm1' })} models={tiny32k} providerNameById={{}} onModelChanged={() => undefined} index={1} />
      </ActiveAgentProvider></AuthProvider></MemoryRouter>,
    );
    fireEvent.click(allByTip('Change model')[0]);
    const helperOptions = optionsNamed(/mid-40k/);
    expect(helperOptions).toHaveLength(1);
    expect(helperOptions[0].disabled).toBe(false);
    expect(helperOptions[0].textContent).not.toMatch(/too small/);
    fireEvent.click(byTip('Change model'));
    const mainOptions = optionsNamed(/mid-40k/);
    expect(mainOptions).toHaveLength(1);
    expect(mainOptions[0].disabled).toBe(true);
    expect(mainOptions[0].textContent).toMatch(/too small for an agent/);
  });
});
