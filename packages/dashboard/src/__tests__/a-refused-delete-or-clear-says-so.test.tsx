// A delete the server REFUSES must say why, and the card stays.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Task } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const permissive = async () => ({ ok: true, data: [] });
  return {
    __esModule: true,
    getAgents: vi.fn(async () => ({ ok: true, data: [] })),
    getModels: vi.fn(async () => ({ ok: true, data: [] })),
    getProviders: vi.fn(async () => ({ ok: true, data: [] })),
    getSettings: vi.fn(async () => ({ ok: true, data: {} })),
    getSetting: vi.fn(async () => ({ ok: true, data: { value: 's' } })),
    getToken: vi.fn(() => null),
    clearToken: vi.fn(),
    deleteTask: vi.fn(async () => ({ ok: true, data: [] })),
    purgeAgent: vi.fn(async () => ({ ok: true, data: [] })),
    archiveOldAgents: vi.fn(async () => ({ ok: true, data: [] })),
    // The rest of the surface is permissive so a mount-time fetch never touches
    // the network.
    getProviderHealth: vi.fn(async () => ({ ok: true, data: [] })),
    getAgent: vi.fn(async () => ({ ok: true, data: {} })),
    updateAgentConfig: vi.fn(async () => ({ ok: true, data: {} })),
    setAgentModel: vi.fn(async () => ({ ok: true, data: {} })),
    stopAgent: vi.fn(async () => ({ ok: true, data: { said: 'Stopped.' } })),
    terminateAgent: vi.fn(async () => ({ ok: true, data: {} })),
    ...Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [
        `fn${i}`,
        vi.fn(permissive),
      ]),
    ),
  } as unknown as typeof import('../lib/api');
});

vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: unknown }) => children };
});

import * as api from '../lib/api';
import { Card } from './helpers/tracker';
import { ToastProvider } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';

// A plain, non-recurring task: nothing special renders, so the delete affordance
// is the only interactive thing the test drives.
const task = {
  id: 'task-1',
  title: 'Refactor the queue',
  priority: 'normal',
  status: 'on_deck',
  scheduleStatus: 'unscheduled',
  runCount: 0,
  repeatInterval: null,
  repeatUnit: null,
  repeatDaysOfWeek: null,
  nextRunAt: null,
  pausedUntil: null,
  assignedTo: null,
  assignedToName: null,
  assignedToGroup: null,
  updatedAt: '2026-10-30T00:00:00Z',
} as unknown as Task;

describe('the task card delete', () => {
  it('a refused delete says so and does not drop the card', async () => {
    const onDeleted = vi.fn();
    vi.mocked(api.deleteTask).mockResolvedValueOnce({ ok: false, error: 'locked' });
    render(
      <ToastProvider>
        <Card task={task} startOpen onChanged={onDeleted} />
        <Dojo3Notifications />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    await screen.findByText('locked');
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('an accepted delete drops the card, as before', async () => {
    const onDeleted = vi.fn();
    vi.mocked(api.deleteTask).mockResolvedValueOnce({ ok: true, data: undefined } as any);
    render(
      <ToastProvider>
        <Card task={task} startOpen onChanged={onDeleted} />
        <Dojo3Notifications />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
  });
});
