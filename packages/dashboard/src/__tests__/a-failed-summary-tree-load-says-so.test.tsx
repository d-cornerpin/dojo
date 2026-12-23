// The summary tree, when they cannot be loaded: the Vault says so and offers Retry, never an empty list.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: unknown }) => children };
});

import * as api from '../lib/api';
import { Memory } from '../pages/Memory';
import { ToastProvider } from '../hooks/useToast';

describe('a failed load of the summaries', () => {
  it('says so and asks again on Retry', async () => {
    vi.mocked(api.getVaultStats).mockResolvedValue({ ok: false, error: 'offline' } as never);
    vi.mocked(api.getMemoryDag).mockResolvedValue({ ok: false, error: 'offline' } as never);
    render(<ToastProvider><Memory /></ToastProvider>);
    fireEvent.click(screen.getByRole('tab', { name: /^Summaries$/ }));

    expect((await screen.findByRole('alert')).textContent).toContain('Could not load summaries: offline. Nothing was changed.');
    expect(screen.queryByText(/No .* yet/)).toBeNull();

    const before = vi.mocked(api.getMemoryDag).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(vi.mocked(api.getMemoryDag).mock.calls.length).toBeGreaterThan(before));
  });
});
