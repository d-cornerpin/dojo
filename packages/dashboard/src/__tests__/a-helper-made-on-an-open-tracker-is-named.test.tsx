// A helper made while the Tracker is open is named on its task's card, not called an ended agent.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getSetting: vi.fn(async () => ({ ok: true, data: { key: 'setting', value: '' } })),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { Tracker } from '../pages/Tracker';
import { emitFrame } from './helpers/frames';

const task = { id: 't1', title: 'Sweep the mat', status: 'in_progress', hold: null, priority: 'normal', assignedTo: 'h1', assignedToName: 'Scout', assignedToGroup: null, assigneeGone: false, scheduleStatus: 'unscheduled', runCount: 0, projectId: null, createdAt: '2026-01-01 00:00:00', updatedAt: new Date().toISOString(), completedAt: null };

it('shows the new helper by name', async () => {
  render(<MemoryRouter><Tracker /></MemoryRouter>);
  await screen.findByRole('button', { name: 'New task' });
  vi.mocked(api.getAgents).mockResolvedValue({ ok: true, data: [{ id: 'h1', name: 'Scout', status: 'working' }] } as never);
  act(() => emitFrame('agent:created', {}));
  act(() => emitFrame('tracker:task_updated', { data: task }));
  fireEvent.click(screen.getByText('Sweep the mat'));
  const select = screen.getByRole('combobox', { name: 'Agent' }) as HTMLSelectElement;
  await waitFor(() => expect(Array.from(select.options, (o) => o.textContent)).toEqual(['Unassigned', 'Scout']));
  expect(select.value).toBe('h1');
});
