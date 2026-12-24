// Closed holds two outcomes: a cancelled card let go on it is no change, and is never sent off as
// "Couldn't be done"; a card that does change column is.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import type { Task } from '@dojo/shared';

vi.mock('../lib/api', () => ({ updateTask: vi.fn(async () => ({ ok: true, data: {} })) }));

import * as api from '../lib/api';
import { cardMover } from '../pages/tracker-card-move';
import { ToastProvider } from '../hooks/useToast';
import { Board, dropOnto } from './helpers/tracker';

const task = (id: string, status: string) => ({ id, title: `Task ${id}`, status, priority: 'normal', assignedTo: null, assignedToName: null, assignedToGroup: null, scheduleStatus: 'unscheduled', repeatInterval: null, repeatUnit: null, repeatDaysOfWeek: null, runCount: 0, nextRunAt: null, pausedUntil: null, scheduledStart: null, createdAt: '2026-01-01 00:00:00', updatedAt: '2026-01-01 00:00:00', completedAt: null }) as unknown as Task;

const drop = (column: string, id: string) => {
  const tasks = [task('t1', 'cancelled'), task('t2', 'fallen'), task('t3', 'on_deck')];
  render(<ToastProvider><Board tasks={tasks} onMove={cardMover(tasks, vi.fn(), vi.fn(), vi.fn())} /></ToastProvider>);
  dropOnto(column, id);
};

beforeEach(() => vi.clearAllMocks());

describe('a cancelled card dropped on its own column stays cancelled', () => {
  it.each(['t1', 't2'])('sends nothing for %s, already in Closed, dropped on Closed', (id) => {
    drop('Closed', id);
    expect(api.updateTask).not.toHaveBeenCalled();
  });

  it.each([['Closed', 't3', 'fallen'], ['Done', 't1', 'complete']])('a drop on %s of %s is sent', (column, id, status) => {
    drop(column, id);
    expect(api.updateTask).toHaveBeenCalledTimes(1);
    expect(api.updateTask).toHaveBeenCalledWith(id, { status });
  });
});
