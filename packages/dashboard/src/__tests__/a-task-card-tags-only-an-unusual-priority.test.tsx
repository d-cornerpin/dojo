// A task card carries a priority tag only when the priority is not the ordinary one.

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Task } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import { TaskCard } from '../components/TaskCard';
import { ToastProvider } from '../hooks/useToast';

const task = (priority: Task['priority']) => ({
  id: 't1', title: 'Call the caterer', priority, status: 'on_deck', hold: null, holdReason: null,
  scheduleStatus: 'unscheduled', runCount: 0, repeatInterval: null, repeatUnit: null, repeatDaysOfWeek: null,
  nextRunAt: null, pausedUntil: null, assignedTo: null, assignedToName: null, assignedToGroup: null,
  updatedAt: '2026-10-30T00:00:00Z', lastMovedAt: '2026-10-30T00:00:00Z',
} as unknown as Task);

const show = (priority: Task['priority']) => render(<ToastProvider><TaskCard task={task(priority)} onClick={() => {}} /></ToastProvider>);

describe('a task card', () => {
  it('shows no tag for a normal priority', () => {
    show('normal');
    expect(screen.queryByText('Normal')).toBeNull();
  });

  it('shows High for a high priority', () => {
    show('high');
    expect(screen.getByText('High')).toBeTruthy();
  });
});
