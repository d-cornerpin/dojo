// Adding a provider under a name another one holds is refused; a taken id alone is numbered; the form's own provider may be tried again.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const server = vi.hoisted(() => ({ ids: [] as string[] }));

vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  getProviders: vi.fn(async () => ({ ok: true, data: server.ids.map((id) => ({ id, name: id })) })),
  createProvider: vi.fn(async (body: { id: string }) => { server.ids.push(body.id); return { ok: true, data: {} }; }),
  validateProvider: vi.fn(async () => ({ ok: false, error: 'bad key' })),
}));
vi.mock('../components/settings/PlatformTab', () => ({ AgentSdkSetup: () => null }));

import * as api from '../lib/api';
import { AddProviderForm } from '../components/settings/ProvidersTab';

const addWithKey = (container: HTMLElement) => {
  fireEvent.change(container.querySelector('input[type="password"]')!, { target: { value: 'sk-example' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
};

beforeEach(() => { vi.mocked(api.createProvider).mockClear(); });

describe('a provider name that is taken', () => {
  it('is refused, and nothing is written', async () => {
    server.ids = ['anthropic'];
    const { container } = render(<AddProviderForm onAdded={() => {}} />);
    addWithKey(container);
    await screen.findByText('That name is already used. Pick another name.');
    expect(api.createProvider).not.toHaveBeenCalled();
  });

  it('is refused with a blank at its end too', async () => {
    server.ids = ['anthropic'];
    const { container } = render(<AddProviderForm onAdded={() => {}} />);
    fireEvent.change(container.querySelector('input[type="text"]')!, { target: { value: 'Anthropic ' } });
    addWithKey(container);
    await screen.findByText('That name is already used. Pick another name.');
    expect(api.createProvider).not.toHaveBeenCalled();
  });

  it('a different name that makes the same id is added under a numbered one', async () => {
    server.ids = ['--'];
    const { container } = render(<AddProviderForm onAdded={() => {}} />);
    fireEvent.change(container.querySelector('input[type="text"]')!, { target: { value: '会社' } });
    addWithKey(container);
    await screen.findByText(/Provider added but validation failed/);
    addWithKey(container);
    await waitFor(() => expect(api.createProvider).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.createProvider).mock.calls.map(([body]) => body.id)).toEqual(['---2', '---2']);
  });

  it('a second try of the form\'s own provider goes through', async () => {
    server.ids = [];
    const { container } = render(<AddProviderForm onAdded={() => {}} />);
    addWithKey(container);
    await screen.findByText(/Provider added but validation failed/);
    addWithKey(container);
    await waitFor(() => expect(api.createProvider).toHaveBeenCalledTimes(2));
  });
});
