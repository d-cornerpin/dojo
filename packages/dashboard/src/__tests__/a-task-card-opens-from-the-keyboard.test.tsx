// A task card is opened by a real button, which Tab reaches and Enter or Space presses; deleting
// does not open it.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { Task } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import { TaskCard } from '../components/TaskCard';
import { ToastProvider } from '../hooks/useToast';

const task = {
  id: 't1', title: 'Call the caterer', priority: 'normal', status: 'on_deck', hold: null, holdReason: null,
  scheduleStatus: 'unscheduled', runCount: 0, repeatInterval: null, repeatUnit: null, repeatDaysOfWeek: null,
  nextRunAt: null, pausedUntil: null, assignedTo: null, assignedToName: null, assignedToGroup: null,
  updatedAt: '2026-10-30T00:00:00Z', lastMovedAt: '2026-10-30T00:00:00Z',
} as unknown as Task;

describe('a task card', () => {
  it('opens from a button the keyboard reaches, and not from delete', () => {
    const onClick = vi.fn();
    render(<ToastProvider><TaskCard task={task} onClick={onClick} /></ToastProvider>);

    const opener = screen.getByRole('button', { name: 'Call the caterer' });
    opener.focus();
    expect(document.activeElement).toBe(opener);
    fireEvent.click(opener);
    expect(onClick).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Delete task' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
