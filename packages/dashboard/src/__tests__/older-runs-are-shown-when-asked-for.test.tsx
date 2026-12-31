// The run history shows the newest page; older runs come when asked for and stay when a new run starts.
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { emitFrame } from './helpers/frames';

const run = (runNumber: number) => ({
  id: `r${runNumber}`, taskId: 't', runNumber, scheduledFor: '2026-10-22 09:00:00', startedAt: null,
  completedAt: null, status: 'complete', assignedTo: null, agentName: null, resultSummary: null, costUsd: null, unpriced: false,
});
let newest = 4;
const getTaskRuns = vi.fn(async (_taskId: string, before?: number) => (before
  ? { ok: true, data: [run(2), run(1)], hasOlder: false }
  : { ok: true, data: [run(newest), run(newest - 1)], hasOlder: true }));

vi.mock('../lib/api', async () => ({
  ...await vi.importActual<Record<string, unknown>>('../lib/api'),
  getTaskRuns: (taskId: string, before?: number) => getTaskRuns(taskId, before),
}));
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import { TaskRunHistory } from '../components/TaskRunHistory';

const shown = () => screen.getAllByText(/^#\d+$/).map((n) => n.textContent);

describe('older runs are shown when asked for', () => {
  it('asks from the oldest run held, and keeps the older ones when a run starts', async () => {
    render(<TaskRunHistory taskId="t" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    await screen.findByText('#1');
    expect(getTaskRuns).toHaveBeenLastCalledWith('t', 3);
    expect(shown()).toEqual(['#4', '#3', '#2', '#1']);
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();

    newest = 5;
    await act(async () => { emitFrame('task:run_started', { data: { taskId: 't' } }); });
    expect(shown()).toEqual(['#5', '#4', '#3', '#2', '#1']);
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();

    // The same run ends: nothing is doubled.
    await act(async () => { emitFrame('task:run_complete', { data: { taskId: 't' } }); });
    expect(shown()).toEqual(['#5', '#4', '#3', '#2', '#1']);

    // More runs than a page while the page slept: no run is missing without a way to reach it.
    newest = 60;
    await act(async () => { emitFrame('task:run_started', { data: { taskId: 't' } }); });
    expect(shown()).toEqual(['#60', '#59']);
    expect(screen.getByRole('button', { name: 'Show older' })).toBeTruthy();
  });

  it('a run that starts while an older page is on its way is neither lost nor doubled', async () => {
    newest = 4;
    render(<TaskRunHistory taskId="t" />);
    const button = await screen.findByRole('button', { name: 'Show older' });
    let arrive = (): void => {};
    getTaskRuns.mockImplementationOnce(() => new Promise((done) => {
      arrive = () => done({ ok: true, data: [run(2), run(1)], hasOlder: false });
    }));
    fireEvent.click(button);
    newest = 5;
    await act(async () => { emitFrame('task:run_started', { data: { taskId: 't' } }); });
    await act(async () => { arrive(); });
    expect(shown()).toEqual(['#5', '#4', '#3', '#2', '#1']);
  });
});
