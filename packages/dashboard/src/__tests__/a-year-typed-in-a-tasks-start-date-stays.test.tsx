// Typing the year of a task's start date passes through years below 1000; the field keeps each one.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import { CreateTaskModal } from '../components/NewTask';

it('keeps the date after the first digit of the year', () => {
  render(<CreateTaskModal agents={[]} projects={[]} onClose={() => {}} onCreate={() => {}} />);
  fireEvent.click(screen.getByRole('switch', { name: 'Schedule this task' }));
  const start = screen.getByLabelText('Start date and time') as HTMLInputElement;
  fireEvent.change(start, { target: { value: '0002-01-05T18:03' } });
  expect(start.value).toBe('0002-01-05T18:03');
});
