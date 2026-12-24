// A closed task card marks only a high priority; the opened card names whichever it is.

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Task } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import { Card } from './helpers/tracker';
import { ToastProvider } from '../hooks/useToast';

const task = (priority: Task['priority']) => ({
  id: 't1', title: 'Call the caterer', priority, status: 'on_deck', hold: null, holdReason: null,
  scheduleStatus: 'unscheduled', runCount: 0, repeatInterval: null, repeatUnit: null, repeatDaysOfWeek: null,
  nextRunAt: null, pausedUntil: null, assignedTo: null, assignedToName: null, assignedToGroup: null,
  updatedAt: '2026-10-30T00:00:00Z', lastMovedAt: '2026-10-30T00:00:00Z',
} as unknown as Task);

const show = (priority: Task['priority']) => render(<ToastProvider><Card task={task(priority)} /></ToastProvider>);

describe('a task card', () => {
  it('shows no mark for a normal or a low priority, and names it once opened', () => {
    for (const [priority, word] of [['normal', 'Normal'], ['low', 'Low']] as const) {
      const { unmount } = show(priority);
      expect(screen.queryByRole('img')).toBeNull();
      expect(screen.queryByText(word)).toBeNull();
      fireEvent.click(screen.getByText('Call the caterer'));
      expect((screen.getByLabelText('Priority') as HTMLSelectElement).selectedOptions[0].textContent).toBe(word);
      unmount();
    }
  });

  it('shows a flag for a high priority', () => {
    show('high');
    expect(screen.getByRole('img', { name: 'High priority' })).toBeTruthy();
  });
});
