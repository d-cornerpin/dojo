// A new task with scheduling switched on and 'Starts' empty is not created: it would begin at once.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { CreateTaskModal } from '../components/NewTask';

afterEach(cleanup);

describe('a new task with scheduling on and no start', () => {
  it('asks for the start instead of creating it, and creates it once scheduling is off', async () => {
    vi.mocked(api.createTask).mockReset().mockResolvedValue({ ok: false, error: 'stop here' });
    render(<CreateTaskModal agents={[]} projects={[]} onClose={() => {}} onCreate={() => {}} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Water the plants' } });
    const schedule = screen.getByRole('switch', { name: 'Schedule this task' });
    fireEvent.click(schedule);
    fireEvent.change(screen.getByLabelText('Start date and time'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create task' }));
    expect(screen.getByText('Pick when it starts, or switch scheduling off.')).toBeTruthy();
    expect(api.createTask).not.toHaveBeenCalled();

    fireEvent.click(schedule);
    fireEvent.click(screen.getByRole('button', { name: 'Create task' }));
    expect(await screen.findByText('stop here')).toBeTruthy();
  });
});
