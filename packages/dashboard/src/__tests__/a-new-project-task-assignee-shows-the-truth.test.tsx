// A new project's task shows the agent that will get it: the main agent while nothing was picked (the server
// gives it that task), else the one picked. What is shown and what is sent are asserted together.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

// The permissive factory the smoke floor uses — every exported FUNCTION answers
// `{ ok: true, data: [] }`, every exported constant stays real.
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getSetting: vi.fn(async (key: string) => ({ ok: true, data: { value: key === 'primary_agent_id' ? 'main' : 'Desk' } })),
  });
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
import { AuthProvider } from '../hooks/useAuth';
import { Tracker } from '../pages/Tracker';
import { pickProject, projectPicker } from './helpers/tracker';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';

/** The shell `App.tsx` puts every page inside — same nesting as the smoke floor. */
const shell = (page: ReactElement) => (
  <MemoryRouter>
    <AuthProvider>
      <OrbProvider>
        <ActiveAgentProvider>
          <RightDockProvider>
            <TechniqueSessionProvider>
              {page}
            </TechniqueSessionProvider>
          </RightDockProvider>
        </ActiveAgentProvider>
      </OrbProvider>
    </AuthProvider>
  </MemoryRouter>
);

const mocked = () => vi.mocked(api);

/** What the board reads back after a create; seeing it means the reload has been answered. */
const filed = {
  id: 't1', title: 'Filed task', status: 'on_deck', evidence: [], dependsOn: [], runCount: 0,
  scheduleStatus: 'unscheduled', createdAt: '2026-10-30T00:00:00Z', updatedAt: '2026-10-30T00:00:00Z',
};

/** The option the select actually displays — what the owner reads as the assignee. */
const shown = (s: HTMLSelectElement) => s.options[s.selectedIndex]?.textContent ?? '';

/** Every select whose options list the agent, i.e. every assignee picker. */
const assigneeSelects = (): HTMLSelectElement[] =>
  screen.getAllByRole('combobox').filter((s) =>
    Array.from((s as HTMLSelectElement).options).some((o) => o.textContent === 'Helper')) as HTMLSelectElement[];

/** Renders the page, opens the modal, fills the project title and one task,
 *  clicks Add, and returns the two assignee selects the task now has. */
const openModalAndAddTask = async (): Promise<{ rowSelect: HTMLSelectElement; addSelect: HTMLSelectElement }> => {
  render(shell(<Tracker />));
  await waitFor(() => expect(projectPicker()).toBeTruthy()); // the header's picker comes with the loaded page
  pickProject('New project');
  fireEvent.change(screen.getByPlaceholderText('Project title'), { target: { value: 'Ship it' } });
  fireEvent.change(screen.getByPlaceholderText('Add a task...'), { target: { value: 'Do it' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));

  const row = screen.getByText('Do it').closest('div') as HTMLElement;
  const rowSelect = within(row).getByRole('combobox') as HTMLSelectElement;
  const addSelect = assigneeSelects().find((s) => !row.contains(s)) as HTMLSelectElement;
  return { rowSelect, addSelect };
};

beforeEach(() => {
  resetFrames();
  mocked().getProjects.mockResolvedValue({ ok: true, data: [] } as never);
  mocked().getAgents.mockResolvedValue({
    ok: true,
    data: [
      { id: 'a1', name: 'Helper', status: 'idle', agentType: 'standard' },
      { id: 'main', name: 'Desk', status: 'idle', agentType: 'standard' },
    ],
  } as never);
  mocked().getTasks.mockResolvedValue({ ok: true, data: [] } as never);
  mocked().createProject.mockImplementation((async () => {
    mocked().getTasks.mockResolvedValue({ ok: true, data: [filed] } as never);
    return { ok: true, data: { projectId: 'p', taskIds: [] } };
  }) as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('a task added to a new project shows its real assignee', () => {
  it('the add-task select names the main agent while nothing was picked', async () => {
    const { addSelect } = await openModalAndAddTask();

    await waitFor(() => expect(shown(addSelect)).toBe('Desk'));
  });

  it('the new task row names it too', async () => {
    const { rowSelect } = await openModalAndAddTask();

    await waitFor(() => expect(shown(rowSelect)).toBe('Desk'));
  });

  it('Create Project sends the task with no assignee', async () => {
    await openModalAndAddTask();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Create project' }));

    await waitFor(() => expect(mocked().createProject).toHaveBeenCalledTimes(1));
    await screen.findByText('Filed task');
    const [body] = mocked().createProject.mock.calls[0];
    expect(body.tasks).toHaveLength(1);
    expect(body.tasks?.[0].assignedTo).toBeUndefined();
  });

  it('a picked agent on the row reaches the door', async () => {
    const { rowSelect } = await openModalAndAddTask();
    fireEvent.change(rowSelect, { target: { value: 'a1' } });
    expect(shown(rowSelect)).toBe('Helper');

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(mocked().createProject).toHaveBeenCalledTimes(1));
    await screen.findByText('Filed task');
    const [body] = mocked().createProject.mock.calls[0];
    expect(body.tasks?.[0].assignedTo).toBe('a1');
  });
});
