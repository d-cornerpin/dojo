import { afterEach, beforeEach, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Task } from '@dojo/shared';
import { Board } from './helpers/tracker';
import { ToastProvider } from '../hooks/useToast';
import { FINISHED_COLUMNS, LIVE_COLUMNS } from '../lib/task-status';

const viewport = (width: number) => (window as unknown as { happyDOM: { setViewport: (v: { width: number }) => void } }).happyDOM.setViewport({ width });
beforeEach(() => viewport(390));
afterEach(() => viewport(1024));

const task = (id: string, status: Task['status'], hold: Task['hold'] = null) => ({ id, title: `Task ${id}`, status, hold, priority: 'normal' }) as Task;
const group = (name: string) => screen.getByRole('button', { name });
const open = () => ['Open', 'Working', 'Handed in', 'Sent back', 'Done', 'Closed']
  .filter((name) => screen.queryByRole('button', { name })?.getAttribute('aria-expanded') === 'true');
const board = (tasks: Task[], columns?: typeof LIVE_COLUMNS | typeof FINISHED_COLUMNS) => <ToastProvider><Board tasks={tasks} columns={columns} /></ToastProvider>;

it('keeps tasks and counts when a person folds even the empty sections', () => {
  render(board([task('t', 'in_progress')]));
  const heading = group('Working');
  expect(screen.getByRole('heading', { name: 'Working' }).contains(heading)).toBe(true);
  expect(heading.closest('.row')?.textContent).toContain('1');
  expect(group('Open').closest('.row')?.textContent).toContain('0');
  const card = screen.getByRole('button', { name: 'Task t' });
  fireEvent.click(heading);
  expect(screen.queryByRole('button', { name: 'Task t' })).toBeNull();
  fireEvent.click(heading);
  expect(screen.getByRole('button', { name: 'Task t' })).toBe(card);
});

it('starts open where work is in progress, blocked or paused, else at the first group with tasks', () => {
  const { unmount } = render(board([task('a', 'on_deck'), task('b', 'in_progress'), task('c', 'sent_back', 'paused')], LIVE_COLUMNS));
  expect(open()).toEqual(['Working', 'Sent back']);
  unmount();
  render(board([task('a', 'handed_in'), task('b', 'sent_back')], LIVE_COLUMNS));
  expect(open()).toEqual(['Handed in']);
});

it("keeps a person's folds through Finished and through a task that moves", () => {
  const tasks = [task('a', 'on_deck'), task('b', 'in_progress')];
  const { rerender } = render(board(tasks, LIVE_COLUMNS));
  fireEvent.click(group('Open'));
  fireEvent.click(group('Working'));
  rerender(board(tasks, FINISHED_COLUMNS));
  rerender(board([...tasks, task('c', 'in_progress')], LIVE_COLUMNS));
  expect(open()).toEqual(['Open']);
});
