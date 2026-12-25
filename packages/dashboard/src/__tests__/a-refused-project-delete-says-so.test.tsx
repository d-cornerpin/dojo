// ════════════════════════════════════════════════════════════════════════════
// A REFUSED PROJECT DELETE SAYS SO — and leaves the board where it was.
//
// The Tracker's "Yes, delete" button threw the answer away: it awaited
// `api.deleteProject` (a `ApiResponse<void>`, `lib/api.ts` 1275), then
// unconditionally moved the filter to 'all', closed the confirm row and
// reloaded. So a server refusal ("has running tasks") looked exactly like
// success — the board silently switched to All while the project stayed put.
//
// The button now takes the response: a refusal rides the dashboard's existing
// toast and touches nothing else; only a success returns to All and reloads.
// ════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import type { Task } from '@dojo/shared';
import { resetFrames } from './helpers/frames';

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
// The toast provider every page mounts inside, recorded not rendered — the
// refusal has to be observable as an `error` call with the server's sentence.
const toast = vi.hoisted(() => ({ calls: [] as Array<{ level: string; message: string }> }));
vi.mock('../hooks/useToast', () => {
  const record = (level: string) => (message: string) => { toast.calls.push({ level, message }); };
  const value = { toasts: [], addToast: () => {}, addActionToast: () => {}, removeToast: () => {}, removeToastByKey: () => {}, info: record('info'), success: record('success'), warning: record('warning'), error: record('error') };
  return { useToast: () => value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { Tracker } from '../pages/Tracker';
import { pickProject, projectPicker } from './helpers/tracker';

const mocked = () => vi.mocked(api);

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

const BY_PROJECT: Record<string, Task[]> = {
  p1: [task('t1', 'Alpha one', 'p1')],
  p2: [task('t2', 'Beta one', 'p2')],
};

const chosen = () => projectPicker().textContent;

/** Mount the Tracker with project p1 selected: the picker then offers
    its delete. */
const renderOnProject = async () => {
  render(<MemoryRouter><Tracker /></MemoryRouter>);
  await screen.findByText('Alpha one');
  pickProject('Alpha');
  await waitFor(() => expect(chosen()).toBe('Alpha'));
};

/** Arm the confirm row, then answer it. */
const clickYesDelete = () => {
  pickProject('Delete this project');
  fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
};

beforeEach(() => {
  resetFrames();
  toast.calls.length = 0;
  const m = mocked();
  m.getProjects.mockResolvedValue({
    ok: true,
    data: [
      { id: 'p1', title: 'Alpha', status: 'active' },
      { id: 'p2', title: 'Beta', status: 'active' },
    ],
  } as never);
  m.getAgents.mockResolvedValue({ ok: true, data: [] } as never);
  m.getTasks.mockImplementation((filter) =>
    Promise.resolve({
      ok: true,
      data: filter?.projectId ? BY_PROJECT[filter.projectId] ?? [] : Object.values(BY_PROJECT).flat(),
    }));
});
afterEach(() => { vi.clearAllMocks(); });

describe('a refused project delete says so', () => {
  it('⚠ a refusal rides the toast and the project filter still shows the selected project', async () => {
    mocked().deleteProject.mockResolvedValue({ ok: false, error: 'has running tasks' } as never);
    await renderOnProject();
    clickYesDelete();

    await waitFor(() => expect(toast.calls).toContainEqual({ level: 'error', message: 'has running tasks' }));
    expect(
      chosen(),
      'the board left a project the server refused to delete',
    ).toBe('Alpha');
  });

  it('tasks being worked on are named in the page and deleting them needs a second yes', async () => {
    mocked().deleteProject
      .mockResolvedValueOnce({ ok: false, status: 409, error: 'Kite is working on Alpha one. Delete anyway?' } as never)
      .mockResolvedValueOnce({ ok: true } as never);
    await renderOnProject();
    clickYesDelete();

    await screen.findByText('Kite is working on Alpha one. Delete anyway?');
    expect(mocked().deleteProject).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(mocked().deleteProject).toHaveBeenLastCalledWith('p1', true));
    await waitFor(() => expect(chosen()).toBe('All projects'));
  });

  it('an accepted delete returns the board to All', async () => {
    mocked().deleteProject.mockResolvedValue({ ok: true } as never);
    await renderOnProject();
    clickYesDelete();

    await waitFor(() => expect(chosen()).toBe('All projects'));
    expect(toast.calls.filter((c) => c.level === 'error')).toEqual([]);
  });
});

describe('a late answer to a project delete', () => {
  it('asks nothing about the project chosen since, and leaves it chosen', async () => {
    let answer!: (v: unknown) => void;
    mocked().deleteProject.mockReturnValue(new Promise((r) => { answer = r; }) as never);
    await renderOnProject();
    clickYesDelete();
    pickProject('Beta');
    await act(async () => { answer({ ok: false, status: 409, error: 'Kite is working on Alpha one. Delete anyway?' }); });

    expect(screen.queryByRole('button', { name: 'Yes, delete' })).toBeNull();
    expect(chosen()).toBe('Beta');
  });
});
