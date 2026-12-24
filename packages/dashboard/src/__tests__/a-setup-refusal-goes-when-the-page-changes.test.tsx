// What an agent step of setup refused is not left hanging over the next page.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { useEffect, type ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', () => ({
  useWebSocket: () => ({ subscribe: () => () => {} }), WebSocketProvider: ({ children }: { children: ReactElement }) => children,
}));
vi.mock('../components/orb/DojoOrb', () => ({ DojoOrb: () => null }));
vi.mock('../components/SetupDeps', () => ({
  SetupDeps: ({ onReady }: { onReady?: (r: boolean) => void }) => { useEffect(() => onReady?.(true), [onReady]); return null; },
  SetupPermissions: () => null,
}));

vi.mock('../lib/door', async () => ({ ...(await vi.importActual<Record<string, unknown>>('../lib/door')), request: vi.fn(async () => ({ ok: true, data: {} })) }));

import * as api from '../lib/api';
import { Setup } from '../pages/Setup';

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const title = (name: string) => screen.findByRole('heading', { level: 1, name });
const next = async (to: string) => {
  await waitFor(() => expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(false));
  press('Next');
  await title(to);
};
const toProviders = async () => {
  render(<MemoryRouter><Setup /></MemoryRouter>);
  press('Begin');
  await next('macOS Permissions');
  await next('AI Providers');
};

describe('a refusal in an agent step of setup', () => {
  it('leaves with its page', async () => {
    const model = { id: 'm1', name: 'M1', apiModelId: 'm1', providerId: 'p', isEnabled: true };
    vi.mocked(api.getModels).mockResolvedValue({ ok: true, data: [model] } as never);
    vi.mocked(api.getSetting).mockResolvedValue({ ok: true, data: { value: '' } } as never);
    vi.mocked(api.getProviders).mockResolvedValue({ ok: true, data: [{ id: 'p', name: 'P', type: 'anthropic', isValidated: true }] } as never);
    vi.mocked(api.getDreamingConfig).mockResolvedValue({ ok: true, data: { modelId: null, dreamTime: '03:00' } } as never);
    vi.mocked(api.updateDreamingConfig).mockResolvedValue({ ok: false, error: 'No such model here.' } as never);
    vi.mocked(api.getHealth).mockResolvedValue({ ok: true, data: { db: 'ok' } } as never);
    vi.mocked(api.generateIdentity).mockResolvedValue({ ok: true, data: {} } as never);
    vi.mocked(api.request).mockResolvedValue({ ok: true, data: {} } as never);
    await toProviders();
    await screen.findByText('Configured providers');
    await next('Models');
    await next('Your Profile');
    fireEvent.change(await screen.findByLabelText('Your name'), { target: { value: 'Alex Example' } });
    fireEvent.change(screen.getByLabelText('About you'), { target: { value: 'Short answers.' } });
    await next('Main Agent');
    fireEvent.change(screen.getAllByLabelText('Agent name').at(-1)!, { target: { value: 'Scout' } });
    await next('Project Manager');
    fireEvent.change(screen.getAllByLabelText('Name').at(-1)!, { target: { value: 'Tracker' } });
    await next('Technique Trainer');
    fireEvent.change(screen.getAllByLabelText('Name').at(-1)!, { target: { value: 'Coach' } });
    await next('Dreamer');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(false));
    press('Next');
    await screen.findByText('No such model here.');
    press('Back');
    await title('Technique Trainer');
    expect(screen.queryByText('No such model here.')).toBeNull();
  });
});
