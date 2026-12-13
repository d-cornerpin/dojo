// The project bar says how many of the selected project's tasks are done, counted over all of them by the
// server, and asks again when one of that project's tasks changes.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import type { Task } from '@dojo/shared';
import { emitFrame, resetFrames } from './helpers/frames';

// Every exported function answers `{ ok: true, data: [] }`, every constant stays real; only the doors below matter.
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function'
      ? vi.fn(async () => ({ ok: true, data: [] }))
      : actual[key];
  }
  stub.getToken = vi.fn(() => null);
  stub.clearToken = vi.fn(() => undefined);
  return stub;
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return {
    useToast: () => stub.value,
    ToastProvider: ({ children }: { children: ReactElement }) => children,
  };
});

import * as api from '../lib/api';
import { Tracker } from '../pages/Tracker';

const mocked = () => vi.mocked(api);

const task = (id: string, title: string, projectId: string): Task =>
  ({
    id, title, projectId, status: 'on_deck', priority: 'normal', scheduleStatus: 'unscheduled',
    assignedTo: null, assignedToName: null, assignedToGroup: null,
    createdAt: '2026-10-27T00:00:00.000Z', updatedAt: '2026-10-27T00:00:00.000Z',
  } as unknown as Task);

const PROJECTS = [
  { id: 'p1', title: 'Alpha', status: 'active' },
  { id: 'p2', title: 'Beta', status: 'active' },
];
const COUNTS = { pending: 0, inProgress: 2, handedIn: 0, sentBack: 0, complete: 60, blocked: 0, failed: 0, cancelled: 1 };

const renderTracker = () => render(<MemoryRouter><Tracker /></MemoryRouter>);

const selectAlpha = async () => {
  renderTracker();
  await screen.findByText('Alpha one');
  fireEvent.change(screen.getByLabelText('Project filter'), { target: { value: 'p1' } });
  await screen.findByText('60 of 62 done');
};

beforeEach(() => {
  resetFrames();
  const m = mocked();
  m.getProjects.mockResolvedValue({ ok: true, data: PROJECTS } as never);
  m.getAgents.mockResolvedValue({ ok: true, data: [] } as never);
  m.getTasks.mockResolvedValue({ ok: true, data: [task('t1', 'Alpha one', 'p1')] } as never);
  m.getProject.mockResolvedValue({ ok: true, data: { ...PROJECTS[0], tasks: [], taskCounts: COUNTS } } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('the project bar shows done of total', () => {
  it('says how many of the selected project\'s tasks are done', async () => {
    await selectAlpha();
    expect(mocked().getProject).toHaveBeenCalledWith('p1');
  });

  it('asks again when one of that project\'s tasks changes', async () => {
    await selectAlpha();
    const before = mocked().getProject.mock.calls.length;
    act(() => { emitFrame('tracker:task_updated', { data: task('t1', 'Alpha one', 'p1') }); });
    await waitFor(() => expect(mocked().getProject).toHaveBeenCalledTimes(before + 1));
  });

  it('shows no done line with all active projects selected', async () => {
    renderTracker();
    await screen.findByText('Alpha one');
    expect(screen.queryByText(/ of .* done/)).toBeNull();
    expect(mocked().getProject).not.toHaveBeenCalled();
  });

  it('does not ask again for another project\'s task', async () => {
    await selectAlpha();
    const before = mocked().getProject.mock.calls.length;
    act(() => { emitFrame('tracker:task_updated', { data: task('t9', 'Beta nine', 'p2') }); });
    await act(async () => { await Promise.resolve(); });
    expect(mocked().getProject).toHaveBeenCalledTimes(before);
  });
});
