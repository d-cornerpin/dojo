// ════════════════════════════════════════════════════════════════════════════
// A STARTER PICK FILLS THE CREATE TASK FORM; NOTHING IS POSTED UNTIL CREATE.
//
// The Create Task dialog starts every field empty. A starter row ("Start from")
// offers one pill per `STARTER_ROUTINES` entry that has a schedule; clicking a
// pill fills the title, description and schedule in one go, and the schedule
// form re-reads its value so the switches show on. The door call is mocked, so
// what is asserted here is exactly what the owner sees and what goes out.
// ════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

// `{ ok: true, data: [] }`, every exported constant stays real.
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
import { AuthProvider } from '../hooks/useAuth';
import { Tracker } from '../pages/Tracker';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';
import { STARTER_ROUTINES } from '../components/StarterRoutines';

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

/** Renders the page and opens the Create Task dialog. */
const openCreateTask = async () => {
  render(shell(<Tracker />));
  fireEvent.click(await screen.findByRole('button', { name: 'New task' }));
};

/** The repeat-unit select of the schedule form: the only one listing 'weekdays'. */
const unitSelect = (): HTMLSelectElement =>
  screen.getAllByRole('combobox').find((s) =>
    Array.from((s as HTMLSelectElement).options).some((o) => o.value === 'weekdays')) as HTMLSelectElement;

/** The starter pills: buttons wearing the schedule form's day-pill classes. */
const pills = (): NodeListOf<Element> =>
  screen.getByText('Start from').nextElementSibling!.querySelectorAll('button');

beforeEach(() => {
  resetFrames();
  mocked().getProjects.mockResolvedValue({ ok: true, data: [] } as never);
  mocked().getAgents.mockResolvedValue({
    ok: true,
    data: [{ id: 'a1', name: 'Helper', status: 'idle', agentType: 'standard' }],
  } as never);
  mocked().getTasks.mockResolvedValue({ ok: true, data: [] } as never);
  mocked().createTask.mockResolvedValue({ ok: true, data: { taskId: 't1' } } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('a starter fills the Create Task form', () => {
  it('clicking Morning brief fills the title, description and schedule', async () => {
    await openCreateTask();
    fireEvent.click(screen.getByRole('button', { name: 'Morning brief' }));

    expect((screen.getByPlaceholderText('Task title') as HTMLInputElement).value).toBe('Morning brief');
    expect((screen.getByPlaceholderText('What needs to be done...') as HTMLTextAreaElement).value)
      .toBe('Write my morning brief and send it to me.');
    expect(screen.getByRole('switch', { name: 'Schedule this task' }).getAttribute('aria-checked')).toBe('true');
    expect(unitSelect().value).toBe('weekdays');
    expect((document.querySelector('input[type="time"]') as HTMLInputElement).value).toBe('07:30');
  });

  it('clicking Day journal fills a minutes schedule and the keep-it-on-this-Mac words', async () => {
    await openCreateTask();
    fireEvent.click(screen.getByRole('button', { name: 'Day journal' }));

    expect((screen.getByPlaceholderText('Task title') as HTMLInputElement).value).toBe('Day journal');
    expect(screen.getByRole('switch', { name: 'Schedule this task' }).getAttribute('aria-checked')).toBe('true');
    expect(unitSelect().value).toBe('minutes');
    expect((document.querySelector('input[type="number"]') as HTMLInputElement).value).toBe('30');
    expect((screen.getByPlaceholderText('What needs to be done...') as HTMLTextAreaElement).value)
      .toContain('assign this to an agent whose model runs on this Mac');
    expect((screen.getByPlaceholderText('What needs to be done...') as HTMLTextAreaElement).value).toContain('uploads folder');
  });

  it('clicking Inbox tidy fills the description and the every-evening schedule', async () => {
    await openCreateTask();
    expect(screen.getByRole('button', { name: 'Inbox tidy' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Research helper' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Inbox tidy' }));
    expect((screen.getByPlaceholderText('Task title') as HTMLInputElement).value).toBe('Inbox tidy');
    expect((screen.getByPlaceholderText('What needs to be done...') as HTMLTextAreaElement).value)
      .toBe('Every evening, archive newsletters and receipts in my inbox and tell me how many you filed.');
    expect(screen.getByRole('switch', { name: 'Schedule this task' }).getAttribute('aria-checked')).toBe('true');
    expect(unitSelect().value).toBe('days');
    expect((document.querySelector('input[type="time"]') as HTMLInputElement).value).toBe('18:00');
  });

  it('pressing Create Task posts the starter once, and not before', async () => {
    await openCreateTask();
    fireEvent.click(screen.getByRole('button', { name: 'Morning brief' }));
    expect(mocked().createTask).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Create task' }));
    await waitFor(() => expect(mocked().createTask).toHaveBeenCalledTimes(1));
    const body = mocked().createTask.mock.calls[0][0] as Record<string, unknown>;
    expect(body.title).toBe('Morning brief');
    expect(body.repeat_unit).toBe('weekdays');
    expect(body.repeat_interval).toBe(1);
    const anchor = new Date(body.anchor_time as string);
    expect(anchor.getHours()).toBe(7);
    expect(anchor.getMinutes()).toBe(30);
  });

  it('offers only projects that have not ended', async () => {
    mocked().getProjects.mockResolvedValue({ ok: true, data: [
      { id: 'p1', title: 'Running work', status: 'active' },
      { id: 'p2', title: 'Finished work', status: 'complete' },
    ] } as never);
    await openCreateTask();

    const offered = within(screen.getByRole('combobox', { name: 'Project' })).getAllByRole('option').map((o) => o.textContent);
    expect(offered).toEqual(['No project', 'Running work']);
  });

  it('the row holds one pill per starter that has a schedule', async () => {
    await openCreateTask();

    expect(pills().length).toBe(STARTER_ROUTINES.filter((s) => s.schedule).length);
  });

  it('editing the title by hand after a pick keeps the edit', async () => {
    await openCreateTask();
    fireEvent.click(screen.getByRole('button', { name: 'Morning brief' }));
    fireEvent.change(screen.getByPlaceholderText('Task title'), { target: { value: 'My own title' } });

    expect((screen.getByPlaceholderText('Task title') as HTMLInputElement).value).toBe('My own title');
  });
});
