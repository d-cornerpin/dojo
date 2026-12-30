// Dream now, finished after the owner typed a search: the vault is reloaded for that search, not for the box as it was.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

const held = vi.hoisted(() => ({ finish: (_: unknown): void => {} }));
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getVaultStats: vi.fn(async () => ({ ok: false, error: 'offline' })),
    triggerDream: vi.fn(() => new Promise((resolve) => { held.finish = resolve; })),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: unknown }) => children };
});

import * as api from '../lib/api';
import { Memory } from '../pages/Memory';
import { ToastProvider } from '../hooks/useToast';

describe('a dream that ends after the owner typed a search', () => {
  it('reloads the vault for the words now in the box', async () => {
    render(<ToastProvider><Memory /></ToastProvider>);
    fireEvent.click(screen.getByRole('tab', { name: /^Dream/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Dream now' }));
    fireEvent.click(screen.getByRole('tab', { name: /^(Entries|Vault)/ }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search vault' }), { target: { value: 'tea' } });
    await waitFor(() => expect(api.getVaultEntries).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'tea' })));
    const before = vi.mocked(api.getVaultEntries).mock.calls.length;

    await act(async () => { held.finish({ ok: true, data: {} }); });

    await waitFor(() => expect(vi.mocked(api.getVaultEntries).mock.calls.length).toBeGreaterThan(before));
    expect(api.getVaultEntries).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'tea' }));
  });
});
