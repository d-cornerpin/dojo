// The AI Providers page: with a chat model of his own on this Mac Next goes on without a question; the Dojo's two are not his.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { useEffect, type ReactElement } from 'react';

const box = vi.hoisted(() => ({ models: [] as unknown[] }));
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getModels: vi.fn(async () => ({ ok: true, data: box.models })),
    getProviders: vi.fn(async () => ({ ok: true, data: [{ id: 'ollama-local', name: 'Ollama (Local)', type: 'ollama', isValidated: true }] })),
    request: vi.fn(async (path: string) => ({ ok: true, data: path === '/setup/ollama/standard' ? { tags: { decision: 'small-a', writer: 'small-b' } } : [] })),
  });
});
vi.mock('../hooks/useWebSocket', () => ({
  useWebSocket: () => ({ subscribe: () => () => {} }), WebSocketProvider: ({ children }: { children: ReactElement }) => children,
}));
vi.mock('../components/orb/DojoOrb', () => ({ DojoOrb: () => null }));
vi.mock('../components/SetupDeps', () => ({
  SetupDeps: ({ onReady }: { onReady?: (r: boolean) => void }) => { useEffect(() => onReady?.(true), [onReady]); return null; },
  SetupPermissions: () => null,
}));

import { Setup } from '../pages/Setup';

const model = (apiModelId: string) => ({ id: apiModelId, providerId: 'ollama-local', name: apiModelId, apiModelId, isEnabled: true, notForAgents: null });
const title = (name: string) => screen.findByRole('heading', { level: 1, name });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const next = async (to: string) => {
  await waitFor(() => expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(false));
  press('Next');
  await title(to);
};
const toProviders = async (models: unknown[]) => {
  box.models = models;
  render(<MemoryRouter><Setup /></MemoryRouter>);
  press('Begin');
  await next('macOS Permissions');
  await next('AI Providers');
};

it('says the local models are ready and goes on without a question', async () => {
  await toProviders([model('small-a'), model('small-b'), model('mine:8b')]);
  await screen.findByText('Your local models are ready. Add a cloud service for harder work, or go on.');
  press('Next');
  await title('Models');
});

it('asks when only the Dojo\'s own two models are there', async () => {
  await toProviders([model('small-a'), model('small-b')]);
  press('Next');
  await screen.findByText('Your agents need a model to answer. Add a service, or a local model on the Equip the Dojo page.');
  expect(screen.getByRole('button', { name: 'Continue without one' })).toBeTruthy();
});
