// A provider key typed and not yet added is added by Next; a refusal keeps the page and says why.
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

const typeKey = () => fireEvent.change(document.querySelector('input[type="password"]') as HTMLInputElement, { target: { value: 'sk-test' } });

describe('Next on the provider step', () => {
  it('stays on a refused key and says why, then adds it and goes on without asking', async () => {
    vi.mocked(api.createProvider).mockResolvedValueOnce({ ok: false, error: 'That key was refused.' } as never);
    vi.mocked(api.validateProvider).mockResolvedValue({ ok: true, data: { valid: true } } as never);
    await toProviders();
    typeKey();
    press('Next');
    await screen.findByText('That key was refused.');
    expect(screen.getByRole('heading', { level: 1, name: 'AI Providers' })).toBeTruthy();

    vi.mocked(api.createProvider).mockResolvedValue({ ok: true, data: {} } as never);
    press('Next');
    await title('Models');
    expect(api.createProvider).toHaveBeenLastCalledWith(expect.objectContaining({ credential: 'sk-test' }));
  });

  it('leaves out an address typed under a type that is no longer chosen', async () => {
    vi.mocked(api.createProvider).mockClear();
    await toProviders();
    const type = () => screen.getByRole('combobox', { name: 'Type' });
    fireEvent.change(type(), { target: { value: 'manual' } });
    fireEvent.change(screen.getByRole('textbox', { name: /Base URL/ }), { target: { value: 'http://localhost:8000/v1' } });
    fireEvent.change(type(), { target: { value: 'openai' } });
    press('Next');
    await screen.findByRole('button', { name: 'Continue without one' });
    expect(api.createProvider).not.toHaveBeenCalled();
  });
});
