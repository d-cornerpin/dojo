// The task window stays open after it saves a note, so it must not ask about words that are already saved.

import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Task } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value };
});

import { TaskDetailPanel } from '../components/TaskDetails';
import * as api from '../lib/api';

const task = {
  id: 't1', title: 'Call the caterer', status: 'on_deck', evidence: [], dependsOn: [], runCount: 0,
  scheduleStatus: 'unscheduled', createdAt: '2026-10-30T00:00:00Z', updatedAt: '2026-10-30T00:00:00Z',
} as unknown as Task;

const open = () => {
  const onClose = vi.fn();
  render(<MemoryRouter><TaskDetailPanel task={task} agents={[]} allTasks={[]} onClose={onClose} onUpdate={() => {}} /></MemoryRouter>);
  return onClose;
};

/** Holds the next answer of one call until the test lets it go. */
const held = (call: (...args: never[]) => unknown) => {
  let answer = () => {};
  vi.mocked(call).mockImplementationOnce(() => new Promise((done) => { answer = () => done({ ok: true, data: [] }); }));
  return () => act(async () => answer());
};

it('keeps the words typed while a note was being added', async () => {
  const answer = held(api.addTaskObservation);
  open();
  const note = screen.getByLabelText('Add a note') as HTMLTextAreaElement;
  fireEvent.change(note, { target: { value: 'one' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
  fireEvent.change(note, { target: { value: 'one and two' } });
  await answer();
  expect(note.value).toBe('one and two');
});

it('still offers to save a schedule changed while the save ran', async () => {
  const answer = held(api.updateTask);
  const onClose = open();
  fireEvent.click(screen.getByRole('switch', { name: 'Schedule this task' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
  fireEvent.change(screen.getByLabelText('Start date and time'), { target: { value: '2027-01-05T09:00' } });
  await answer();
  expect(screen.getByRole('button', { name: 'Save schedule' })).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(onClose).not.toHaveBeenCalled();
});

it('asks while a note is unsaved and closes at once after it is added', async () => {
  const onClose = open();
  const note = screen.getByLabelText('Add a note') as HTMLTextAreaElement;
  fireEvent.change(note, { target: { value: 'Ask about Friday' } });

  fireEvent.keyDown(document, { key: 'Escape' });
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: 'Escape' });

  fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
  await waitFor(() => expect(note.value).toBe(''));
  await waitFor(() => expect((screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
});
