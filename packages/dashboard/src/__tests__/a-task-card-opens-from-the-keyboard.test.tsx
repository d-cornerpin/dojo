// A task card is opened in place by a real button, which Tab reaches and Enter or Space presses; what is
// pressed inside it does not close it, the button does.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { Task } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import { Card } from './helpers/tracker';
import { ToastProvider } from '../hooks/useToast';

const task = {
  id: 't1', title: 'Call the caterer', priority: 'normal', status: 'on_deck', hold: null, holdReason: null,
  scheduleStatus: 'unscheduled', runCount: 0, repeatInterval: null, repeatUnit: null, repeatDaysOfWeek: null,
  nextRunAt: null, pausedUntil: null, assignedTo: null, assignedToName: null, assignedToGroup: null,
  updatedAt: '2026-10-30T00:00:00Z', lastMovedAt: '2026-10-30T00:00:00Z',
} as unknown as Task;

describe('a task card', () => {
  it('opens from a button the keyboard reaches, and stays open while it is used', () => {
    const onClick = vi.fn();
    render(<ToastProvider><Card task={task} onToggled={onClick} /></ToastProvider>);

    const opener = screen.getByRole('button', { name: 'Call the caterer' });
    opener.focus();
    expect(document.activeElement).toBe(opener);
    fireEvent.click(opener);
    expect(onClick).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(opener.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(opener);
    expect(opener.getAttribute('aria-expanded')).toBe('false');
  });
});
