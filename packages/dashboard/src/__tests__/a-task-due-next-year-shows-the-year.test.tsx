import { afterEach, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Task } from '@dojo/shared';
import { Card } from './helpers/tracker';
import { ToastProvider } from '../hooks/useToast';

afterEach(() => { vi.useRealTimers(); });

it('keeps the year and time on a task due just after New Year', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 31, 9));
  const task = {
    id: 't', title: 'Send agenda', status: 'on_deck', priority: 'normal',
    scheduleStatus: 'waiting', nextRunAt: new Date(2027, 0, 1, 10, 30).toISOString(),
  } as Task;
  render(<ToastProvider><Card task={task} /></ToastProvider>);
  expect(screen.getByText(/Jan 1, 2027.*10:30/)).toBeTruthy();
});
