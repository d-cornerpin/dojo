// A scheduled task's card says who made it; a task that is not scheduled shows no such line.
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Task } from '@dojo/shared';
import { TaskCard } from '../components/TaskCard';
import { ToastProvider } from '../hooks/useToast';

const task = (scheduleStatus: string) => ({ id: 't1', title: 'Task t1', status: 'on_deck', hold: null, holdReason: null, priority: 'normal', assignedTo: null, assignedToName: null, assignedToGroup: null, assigneeGone: false, scheduleStatus, isPaused: false, nextRunAt: null, repeatInterval: null, repeatUnit: null, runCount: 0, madeBy: 'Made by Kite', createdAt: '2026-10-01 00:00:00', updatedAt: '2026-10-01 00:00:00', lastMovedAt: '2026-10-01 00:00:00', completedAt: null }) as unknown as Task;

const renderCard = (t: Task) => render(<ToastProvider><TaskCard task={t} onClick={() => {}} /></ToastProvider>);

describe('a scheduled task card says who made it', () => {
  it('shows who made a scheduled task', () => {
    renderCard(task('waiting'));
    expect(screen.getByText('Made by Kite')).toBeTruthy();
  });

  it('shows no maker on a task that is not scheduled', () => {
    renderCard(task('unscheduled'));
    expect(screen.queryByText(/Made by/)).toBeNull();
  });
});
