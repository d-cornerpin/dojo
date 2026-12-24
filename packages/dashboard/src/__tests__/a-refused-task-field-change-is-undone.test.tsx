// A refused change of a task's status or priority in its opened card says why and puts the old value back;
// an accepted one keeps the new value and reloads once.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Task } from '@dojo/shared';

// The permissive factory the smoke floor uses — every exported FUNCTION answers
// `{ ok: true, data: [] }`, every exported constant stays real — so the panel
// mounts on its own terms (its task_log feed included) and the door this file is
// about is the only override.
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
import { ToastProvider } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';
import { Card } from './helpers/tracker';

const task = {
  id: 't1',
  title: 'Write the guide',
  status: 'on_deck',
  priority: 'normal',
  assignedTo: '',
  evidence: [],
  dependsOn: [],
  phase: 'build',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  scheduledStart: null,
  repeatInterval: null,
  repeatUnit: null,
  repeatEndType: 'never',
  repeatEndValue: null,
  repeatDaysOfWeek: null,
  anchorTime: null,
  scheduleStatus: 'unscheduled',
  nextRunAt: null,
  isPaused: false,
  runCount: 0,
} as unknown as Task;

const renderPanel = () => {
  const onUpdate = vi.fn();
  render(
    <ToastProvider>
      <Card task={task} startOpen onChanged={onUpdate} />
      <Dojo3Notifications />
    </ToastProvider>,
  );
  return onUpdate;
};

const selectFor = (name: string) => screen.getByLabelText(name) as HTMLSelectElement;

beforeEach(() => {
  vi.mocked(api.updateTask).mockResolvedValue({ ok: true, data: {} } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('a refused task field change is undone', () => {
  it('a refused status change toasts the reason and puts the select back', async () => {
    vi.mocked(api.updateTask).mockResolvedValueOnce({ ok: false, error: 'not allowed' } as never);
    const onUpdate = renderPanel();

    const status = selectFor('Status');
    fireEvent.change(status, { target: { value: 'complete' } });

    await waitFor(() => expect(screen.getByText('not allowed')).toBeTruthy());
    expect(status.value).toBe('on_deck');
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('an accepted status change keeps the new value and reloads once', async () => {
    const onUpdate = renderPanel();

    const status = selectFor('Status');
    fireEvent.change(status, { target: { value: 'complete' } });

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(status.value).toBe('complete');
  });

  it('a refused priority change toasts the reason and puts the select back', async () => {
    vi.mocked(api.updateTask).mockResolvedValueOnce({ ok: false, error: 'not allowed' } as never);
    const onUpdate = renderPanel();

    const priority = selectFor('Priority');
    fireEvent.change(priority, { target: { value: 'high' } });

    await waitFor(() => expect(screen.getByText('not allowed')).toBeTruthy());
    expect(priority.value).toBe('normal');
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('an accepted priority change keeps the new value and reloads once', async () => {
    const onUpdate = renderPanel();

    const priority = selectFor('Priority');
    fireEvent.change(priority, { target: { value: 'high' } });

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(priority.value).toBe('high');
  });
});
