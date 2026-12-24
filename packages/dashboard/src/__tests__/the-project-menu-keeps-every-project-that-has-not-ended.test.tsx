// The project menu lists every project that has not ended, and a project deleted elsewhere leaves the board with its tasks.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import type { Task } from '@dojo/shared';
import { emitFrame, resetFrames } from './helpers/frames';

// The permissive factory the smoke floor uses — every exported FUNCTION answers
// `{ ok: true, data: [] }`, every exported constant stays real — so the page
// mounts on its own terms and only the doors below carry the story.
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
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
import { pickProject, projectPicker } from './helpers/tracker';

const mocked = () => vi.mocked(api);
const renderTracker = () => render(<MemoryRouter><Tracker /></MemoryRouter>);

/** The smallest task a card renders from: identity, column, and the foot line. */
const task = (id: string, title: string, projectId: string): Task =>
  ({
    id,
    title,
    projectId,
    status: 'on_deck',
    priority: 'normal',
    scheduleStatus: 'unscheduled',
    assignedTo: null,
    assignedToName: null,
    assignedToGroup: null,
    createdAt: '2026-10-27T00:00:00.000Z',
    updatedAt: '2026-10-27T00:00:00.000Z',
  } as unknown as Task);

beforeEach(() => {
  resetFrames();
  const m = mocked();
  m.getProjects.mockResolvedValue({
    ok: true,
    data: ['active', 'handed_in', 'sent_back', 'complete', 'cancelled', 'fallen']
      .map((status) => ({ id: status, title: `The ${status} project`, status })),
  } as never);
  m.getAgents.mockResolvedValue({ ok: true, data: [] } as never);
  m.getTasks.mockResolvedValue({ ok: true, data: [task('t1', 'Its task', 'handed_in'), task('t2', 'A loose task', 'none')] } as never);
});
afterEach(() => { vi.clearAllMocks(); });

const listed = (): string[] => {
  fireEvent.click(projectPicker());
  const names = [...screen.getByRole('menu').querySelectorAll('button')].map((b) => b.textContent ?? '').filter((t) => t.startsWith('The '));
  fireEvent.click(projectPicker());
  return names;
};

describe('the project menu', () => {
  it('keeps a handed-in and a sent-back project, and leaves out the ended ones', async () => {
    renderTracker();
    await screen.findByText('Its task');
    expect(listed()).toEqual(['The active project', 'The handed_in project', 'The sent_back project']);
  });

  it('drops a deleted project and its tasks, and goes back to all projects', async () => {
    renderTracker();
    await screen.findByText('Its task');
    pickProject('The handed_in project');

    // The reload that follows never answers, so what the board shows now is its own doing.
    mocked().getProjects.mockReturnValue(new Promise(() => {}));
    act(() => { emitFrame('tracker:row_deleted', { data: { id: 'handed_in' } }); });
    await waitFor(() => expect(projectPicker().textContent).toContain('All projects'));
    expect(listed()).toEqual(['The active project', 'The sent_back project']);
    expect(screen.queryByText('Its task')).toBeNull();
    expect(screen.getByText('A loose task')).toBeTruthy();
  });
});
