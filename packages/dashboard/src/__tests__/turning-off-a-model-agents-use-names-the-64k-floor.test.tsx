// Settings > Models: the question shown when turning off a model agents use names
// the 64K floor the server moves them to.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';

const toasts = vi.hoisted(() => ({ calls: [] as Array<{ level: string; message: string }> }));
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const t = fakeToast();
  toasts.calls = t.calls;
  return { useToast: () => t.value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { ModelsTab } from '../components/settings/ModelsTab';

const model = { id: 'm1', name: 'm1', apiModelId: 'm1', providerId: 'p', capabilities: ['chat'], isEnabled: true, inputCostPerM: 0, outputCostPerM: 0 } as never;

beforeEach(() => {
  toasts.calls.length = 0;
  vi.mocked(api.getSetting).mockResolvedValue({ ok: true, data: { value: '' } } as never);
  vi.mocked(api.getModels).mockResolvedValue({ ok: true, data: [model] } as never);
  vi.mocked(api.getProviders).mockResolvedValue({ ok: true, data: [{ id: 'p', name: 'Prov', type: 'anthropic' }] } as never);
  vi.mocked(api.getAgent).mockResolvedValue({ ok: true, data: { modelId: 'm1' } } as never);
  vi.mocked(api.checkModelUsage).mockResolvedValue({ ok: true, data: { usages: [] } } as never);
  vi.mocked(api.disableModels).mockResolvedValue({ ok: true, data: { disabled: 1, agentsMoved: 0 } } as never);
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

const openAndFindSwitch = async () => {
  render(<ModelsTab />);
  const group = await screen.findByText('Prov');
  if (!document.querySelector('button[role="switch"]')) fireEvent.click(group);
  return (await waitFor(() => {
    const el = document.querySelector('button[role="switch"]');
    if (!el) throw new Error('no switch');
    return el;
  })) as HTMLElement;
};

describe('turning off a model agents use', () => {
  it('asks with the 64K floor and stops on no', async () => {
    vi.mocked(api.checkModelUsage).mockResolvedValue({ ok: true, data: { usages: [{ usedBy: [{ name: 'Dock Desk' }] }] } } as never);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(await openAndFindSwitch());
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    const question = confirm.mock.calls[0][0];
    expect(question).toContain('Dock Desk');
    expect(question).toMatch(/another model of 64K or more/);
    expect(api.disableModels).not.toHaveBeenCalled();
  });
});
