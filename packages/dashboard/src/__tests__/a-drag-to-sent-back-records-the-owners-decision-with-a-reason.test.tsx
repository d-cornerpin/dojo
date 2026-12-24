// A handed-in card dropped on Sent back opens where the owner writes why; nothing is sent until he presses
// Send back, and then it goes through his decision with that reason, never a raw status write.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Task } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});

import * as api from '../lib/api';
import { Tracker } from '../pages/Tracker';
import { ToastProvider } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';
import { dropOnto } from './helpers/tracker';

const task = { id: 't1', title: 'Write the report', status: 'handed_in', priority: 'normal', assignedTo: null, scheduleStatus: 'unscheduled', runCount: 0, dependsOn: [], evidence: [], createdAt: '2026-01-01 00:00:00', updatedAt: '2026-01-01 00:00:00' } as unknown as Task;

const dropOnSentBack = async (status: Task['status'] = 'handed_in') => {
  vi.mocked(api.getTasks).mockResolvedValue({ ok: true, data: [{ ...task, status }] } as never);
  render(<ToastProvider><MemoryRouter><Tracker /></MemoryRouter><Dojo3Notifications /></ToastProvider>);
  await screen.findByText('Write the report');
  dropOnto('Sent back', 't1');
};

describe('a drag to Sent back records the owner\'s decision with a reason', () => {
  beforeEach(() => vi.clearAllMocks());

  it('opens the card for the reason and sends it back through his decision', async () => {
    await dropOnSentBack();
    const send = await screen.findByRole('button', { name: 'Send back' });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Reason for your decision')));
    expect(api.decideTask).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Reason for your decision'), { target: { value: 'The totals are wrong' } });
    fireEvent.click(send);
    await waitFor(() => expect(api.decideTask).toHaveBeenCalledWith('t1', 'send_back', 'The totals are wrong'));
    expect(api.updateTask).not.toHaveBeenCalled();
  });

  it('refuses a card that was not handed in, and does not open it', async () => {
    await dropOnSentBack('in_progress');
    await screen.findByText('Only a task that was handed in can be sent back.');
    expect(screen.queryByLabelText('Status')).toBeNull();
    expect(api.updateTask).not.toHaveBeenCalled();
  });
});
