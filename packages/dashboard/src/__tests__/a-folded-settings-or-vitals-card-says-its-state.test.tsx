// A card that folded says its state while closed, keeps what was typed, and opens when it needs the person.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const t = fakeToast();
  return { useToast: () => t.value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { DreamingTab } from '../components/settings/DreamingTab';
import { RouterConfig } from '../components/RouterConfig';
import { Health } from '../pages/Health';

const ok = (data: unknown) => ({ ok: true, data }) as never;
const head = (name: string) => screen.findByRole('button', { name });
const isOpen = (el: HTMLElement) => el.getAttribute('aria-expanded') === 'true';
const closedWords = (el: HTMLElement) => el.closest('.fold')!.querySelector('.fold__closed')!.textContent;

beforeEach(() => {
  const m = vi.mocked(api);
  m.getDreamingConfig.mockResolvedValue(ok({ modelId: null, dreamTime: '03:00' }));
  m.getHealerConfig.mockResolvedValue(ok({ modelId: null, healerTime: '04:00', healerMode: 'active' }));
  m.getHealerDiagnostic.mockResolvedValue(ok({ created_at: '2026-01-01 04:00:00', critical_count: 2, warning_count: 0, info_count: 0 }));
  m.getLatestDream.mockResolvedValue(ok(null));
  m.getHealth.mockResolvedValue(ok({ uptime: 3600, db: 'ok', agents: 1, memory: { used: 1, total: 2 } }));
  m.getResources.mockResolvedValue(ok({ memory: { used: 1, total: 2, percentage: 63 }, cpu: { usage: 37 }, ollama: null }));
  m.getWatchdogStatus.mockResolvedValue(ok({ running: true, lastHeartbeat: null, lastAlert: null }));
  m.getIMBridgeStatus.mockResolvedValue(ok({ enabled: false, connected: false }));
  m.getWatcherStatus.mockResolvedValue({ ok: false, error: 'x' } as never);
  m.request.mockResolvedValue({ ok: false, error: 'x' } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('the Sensei cards', () => {
  it('start closed with their state, and keep an unsaved time and say so', async () => {
    render(<DreamingTab />);
    const dreaming = await head('Dreaming');
    const healing = await head('Healing');
    expect([isOpen(dreaming), isOpen(healing)]).toEqual([false, false]);
    expect(closedWords(dreaming)).toContain('Every night at 03:00');
    await waitFor(() => expect(closedWords(healing)).toContain('2 critical'));
    expect(closedWords(healing)).toContain('Active, daily at 04:00');
    fireEvent.click(dreaming);
    const time = dreaming.closest('.fold')!.querySelector<HTMLInputElement>('input[type="time"]')!;
    fireEvent.change(time, { target: { value: '05:30' } });
    fireEvent.click(dreaming);
    expect(dreaming.closest('.fold')!.querySelector('[data-unsaved="true"]')).not.toBeNull();
    expect(time.value).toBe('05:30');
  });
});

describe('the router tiers', () => {
  it('say their models while closed, and open when a tier has none', async () => {
    const model = { modelId: 'a', modelName: 'Alpha', priority: 0 };
    render(
      <RouterConfig
        config={{ dimensions: [], tiers: [
          { id: 'light', name: 'Light', description: '', models: [model, { ...model, modelId: 'b', modelName: 'Beta', priority: 1 }] },
          { id: 'heavy', name: 'Heavy', description: '', models: [] },
        ] }}
        onUpdateTierModels={async () => {}}
        onUpdateDimension={async () => {}}
      />,
    );
    const light = await head('Light');
    expect(isOpen(light)).toBe(false);
    expect(closedWords(light)).toContain('2 models, Alpha first');
    expect(isOpen(await head('Heavy'))).toBe(true);
  });
});

describe('the Vitals cards', () => {
  it('start closed with the readings and "All running"', async () => {
    vi.mocked(api).request.mockImplementation(async (path) => (path === '/system/tunnel' ? ok({ enabled: false }) : { ok: false, error: 'x' } as never));
    render(<MemoryRouter><Health /></MemoryRouter>);
    const mac = await head('This Mac');
    expect(isOpen(mac)).toBe(false);
    expect(closedWords(mac)).toContain('Up 1h 0m, memory 63%, CPU 37%');
    expect(isOpen(await head('Services'))).toBe(false);
    expect(closedWords(await head('Services'))).toContain('All running');
  });

  const stopped = { memory: { used: 1, total: 2, percentage: 63 }, cpu: { usage: 37 }, ollama: { running: false, models: [] }, ollamaLock: { slots: [], queuedRequests: 1, queuedModels: [], sameModelWaiters: 0, sameModelWaitingModels: [] } };

  it('say nothing of a stopped Ollama on a box without one, and stay closed for waiting requests', async () => {
    vi.mocked(api).getResources.mockResolvedValue(ok(stopped));
    vi.mocked(api).getProviderHealth.mockResolvedValue(ok([{ id: 'c', name: 'Cloud', type: 'anthropic', healthy: true }]));
    render(<MemoryRouter><Health /></MemoryRouter>);
    const mac = await head('This Mac');
    await waitFor(() => expect(closedWords(mac)).toContain('1 waiting'));
    expect(closedWords(mac)).not.toContain('Ollama stopped');
    expect(isOpen(mac)).toBe(false);
  });

  it('open for a stopped Ollama on a box that uses it', async () => {
    vi.mocked(api).getResources.mockResolvedValue(ok(stopped));
    vi.mocked(api).getProviderHealth.mockResolvedValue(ok([{ id: 'o', name: 'Ollama', type: 'ollama', healthy: false }]));
    render(<MemoryRouter><Health /></MemoryRouter>);
    const mac = await head('This Mac');
    await waitFor(() => expect(isOpen(mac)).toBe(true));
  });

  it('call a typed recipient unsaved', async () => {
    vi.mocked(api).getIMBridgeStatus.mockResolvedValue(ok({ enabled: true, connected: true, ownerAddress: 'me@example.com' }));
    render(<MemoryRouter><Health /></MemoryRouter>);
    const services = await head('Services');
    fireEvent.click(services);
    const unsaved = () => services.closest('.fold')!.querySelector('[data-unsaved="true"]');
    expect(unsaved()).toBeNull();
    fireEvent.change(screen.getByLabelText('Send the test to'), { target: { value: 'friend@example.com' } });
    expect(unsaved()).not.toBeNull();
  });

  it('open and name what is wrong', async () => {
    vi.mocked(api).getHealth.mockResolvedValue(ok({ uptime: 1, db: 'error', agents: 1, memory: { used: 1, total: 2 } }));
    vi.mocked(api).getWatchdogStatus.mockResolvedValue(ok({ running: false, lastHeartbeat: null, lastAlert: null }));
    render(<MemoryRouter><Health /></MemoryRouter>);
    const mac = await head('This Mac');
    await waitFor(() => expect(isOpen(mac)).toBe(true));
    const services = await head('Services');
    await waitFor(() => expect(isOpen(services)).toBe(true));
    fireEvent.click(services);
    expect(closedWords(services)).toContain('Watchdog stopped');
  });
});
