// Compact now, finished after the owner picked another agent: neither a reload for the old agent nor its result note.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

const held = vi.hoisted(() => ({ finish: (_: unknown): void => {} }));
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getAgents: vi.fn(async () => ({ ok: true, data: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }] })),
    getSetting: vi.fn(async () => ({ ok: true, data: { key: 'primary_agent_id', value: 'one' } })),
    getMemoryDag: vi.fn(async () => ({ ok: true, data: { summaries: [], links: [] } })),
    getVaultStats: vi.fn(async () => ({ ok: false, error: 'offline' })),
    triggerCompaction: vi.fn(() => new Promise((resolve) => { held.finish = resolve; })),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: unknown }) => children };
});

import * as api from '../lib/api';
import { Memory } from '../pages/Memory';
import { ToastProvider } from '../hooks/useToast';

describe('a compaction that ends after the owner switched agent', () => {
  it('leaves the new agent\'s summaries on screen and says nothing about the old one', async () => {
    render(<ToastProvider><Memory /></ToastProvider>);
    fireEvent.click(screen.getByRole('tab', { name: /^Summaries$/ }));
    const picker = await screen.findByRole('combobox', { name: 'Agent' });
    await waitFor(() => expect((picker as HTMLSelectElement).value).toBe('one'));
    fireEvent.click(screen.getByRole('button', { name: 'Compact now' }));
    fireEvent.change(picker, { target: { value: 'two' } });
    await waitFor(() => expect(api.getMemoryDag).toHaveBeenLastCalledWith('two'));
    const before = vi.mocked(api.getMemoryDag).mock.calls.length;

    await act(async () => { held.finish({ ok: true, data: { leafSummariesCreated: 3 } }); });

    expect(vi.mocked(api.getMemoryDag).mock.calls.length).toBe(before);
    expect(screen.queryByText('Created 3 summaries')).toBeNull();
  });
});
