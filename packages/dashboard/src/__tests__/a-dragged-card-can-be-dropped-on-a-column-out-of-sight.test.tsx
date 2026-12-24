// While a card is dragged, the columns that are not on the board stand beside New task to drop it on.
import { describe, it, expect, vi } from 'vitest';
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

const task = { id: 't1', title: 'Order flyers', status: 'on_deck', priority: 'normal', assignedTo: null, scheduleStatus: 'unscheduled', runCount: 0, dependsOn: [], evidence: [], createdAt: '2026-01-01 00:00:00', updatedAt: '2026-01-01 00:00:00' } as unknown as Task;

describe('a dragged card', () => {
  it('finds Done and Closed while it is dragged, and only then', async () => {
    vi.mocked(api.getTasks).mockResolvedValue({ ok: true, data: [task] } as never);
    render(<ToastProvider><MemoryRouter><Tracker /></MemoryRouter></ToastProvider>);
    const card = (await screen.findByText('Order flyers')).closest('article')!;
    expect(screen.queryByText('Done')).toBeNull();

    const data = { setData: vi.fn(), getData: () => 't1' };
    fireEvent.dragStart(card, { dataTransfer: data });
    const done = await screen.findByText('Done');
    expect(screen.getByText('Closed')).toBeTruthy();

    fireEvent.drop(done, { dataTransfer: data });
    fireEvent.dragEnd(card, { dataTransfer: data });
    await waitFor(() => expect(api.updateTask).toHaveBeenCalledWith('t1', { status: 'complete' }));
    expect(await screen.findByRole('button', { name: 'Finished 1' })).toBeTruthy();
  });
});
