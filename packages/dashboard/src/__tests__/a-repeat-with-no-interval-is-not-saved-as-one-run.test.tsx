// A new task showing Repeat on is never saved without its repeat: half a rule is sent whole, and the
// server's refusal is shown with the window still open.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { CreateTaskModal } from '../components/NewTask';

afterEach(cleanup);

describe('a new task with half a repeat rule', () => {
  it.each(['Repeat every', 'Start date and time'])('sends the repeat and shows the refusal when "%s" is emptied', async (field) => {
    vi.mocked(api.createTask).mockReset().mockResolvedValue({ ok: false, error: 'Half a repeat rule.' });
    const onClose = vi.fn();
    render(<CreateTaskModal agents={[]} projects={[]} onClose={onClose} onCreate={() => {}} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Water the plants' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Schedule this task' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Repeat' }));
    fireEvent.change(screen.getByLabelText(field), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create task' }));
    expect(await screen.findByText('Half a repeat rule.')).toBeTruthy();
    expect(vi.mocked(api.createTask).mock.calls[0]![0]).toMatchObject({ repeat_unit: 'days' });
    expect(onClose).not.toHaveBeenCalled();
  });
});
