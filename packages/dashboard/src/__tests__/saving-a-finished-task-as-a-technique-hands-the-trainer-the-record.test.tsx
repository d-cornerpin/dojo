// "Save as technique" on a finished task: the Trainer is handed the task's record inside the hidden
// context, before the owner's own words.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { NEW_SESSION_DIVIDER } from '@dojo/shared';

const request = vi.hoisted(() => vi.fn());
const getSetting = vi.hoisted(() => vi.fn());
const getChatHistory = vi.hoisted(() => vi.fn());
const getTrackerTask = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return { ...actual, request, getSetting, getChatHistory, getTrackerTask };
});
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ subscribe: () => () => {} }) }));
vi.mock('../components/RightDockProvider', () => ({ useRightDock: () => ({ open: () => {}, close: () => {} }) }));
vi.mock('../components/TechniqueMatDock', () => ({ TechniqueMatDock: () => null }));

import { TechniqueSessionRoute } from '../pages/TechniqueSessionRoute';
import { TechniqueSessionProvider, useTechniqueSession, USER_PROMPT_MARKER_OPEN, type TechniqueSessionApi } from '../components/TechniqueSessionProvider';

let latest: TechniqueSessionApi;
const Probe = () => { latest = useTechniqueSession(); return null; };
const mount = () => render(<MemoryRouter><TechniqueSessionProvider><Probe /></TechniqueSessionProvider></MemoryRouter>);
const mountRoute = () => render(
  <MemoryRouter initialEntries={['/techniques/new?task=T1']}>
    <TechniqueSessionProvider>
      <Routes><Route path="/techniques/new" element={<TechniqueSessionRoute />} /></Routes>
      <Probe />
    </TechniqueSessionProvider>
  </MemoryRouter>,
);
const finished = { id: 'T1', title: 'Book the venue', status: 'complete', goal: 'A room for 40', result: 'Booked for 40' };
async function firstContext(): Promise<string> {
  await waitFor(() => expect(getTrackerTask).toHaveBeenCalledWith('T1'));
  await waitFor(() => expect(latest.ready).toBe(true));
  return latest.prepareOutgoing('make this a technique').outgoing;
}

beforeEach(() => {
  request.mockReset(); getSetting.mockReset(); getChatHistory.mockReset(); getTrackerTask.mockReset();
  getSetting.mockResolvedValue({ ok: true, data: { key: 'k', value: 'trainer-1' } });
  getChatHistory.mockResolvedValue({ ok: true, data: [] });
  request.mockResolvedValue({ ok: true, data: {} });
});

describe('saving a finished task as a technique hands the Trainer the record', () => {
  it('a new session started from a record carries it in the first message, before the typed words', async () => {
    mount();
    act(() => latest.start('new', undefined, 'task T1: "Book the venue"\nResult: Booked for 40'));
    await waitFor(() => expect(latest.ready).toBe(true));
    const { outgoing } = latest.prepareOutgoing('make this a technique');
    expect(outgoing).toContain('Start from this finished task:');
    expect(outgoing).toContain('task T1: "Book the venue"');
    expect(outgoing).toContain('Result: Booked for 40');
    expect(outgoing.endsWith(`${USER_PROMPT_MARKER_OPEN}make this a technique`)).toBe(true);
  });

  it('an earlier build conversation in the history does not swallow the record', async () => {
    getChatHistory.mockResolvedValue({ ok: true, data: [{ role: 'user', content: 'I want to build a new technique' }, { role: 'assistant', content: 'x' }] });
    getTrackerTask.mockResolvedValue({ ok: true, data: finished });
    mountRoute();
    expect(await firstContext()).toContain('Start from this finished task:');
  });

  it('a build conversation from before the last reset is not resumed', async () => {
    getChatHistory.mockResolvedValue({ ok: true, data: [{ role: 'user', content: 'I want to build a new technique' }, { role: 'system', content: NEW_SESSION_DIVIDER }] });
    mount();
    await waitFor(() => expect(getSetting).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    act(() => latest.start('new'));
    await waitFor(() => expect(latest.ready).toBe(true));
    expect(latest.prepareOutgoing('hello').outgoing).toContain('I want to build a new technique for the dojo');
  });

  it('the route at ?task= starts from the finished task named in the address', async () => {
    getTrackerTask.mockResolvedValue({ ok: true, data: finished });
    mountRoute();
    const outgoing = await firstContext();
    expect(outgoing).toContain('Start from this finished task:');
    expect(outgoing).toContain('task T1: "Book the venue"');
    expect(outgoing).toContain('Result: Booked for 40');
  });

  it('a reload of the same address gives the same context', async () => {
    getTrackerTask.mockResolvedValue({ ok: true, data: finished });
    const first = mountRoute();
    const before = await firstContext();
    first.unmount();
    getTrackerTask.mockClear();
    mountRoute();
    expect(await firstContext()).toBe(before);
  });

  it('a task that is not finished starts a plain new session', async () => {
    getTrackerTask.mockResolvedValue({ ok: true, data: { ...finished, status: 'in_progress' } });
    mountRoute();
    expect(await firstContext()).not.toContain('Start from this finished task:');
  });

  it('a task that is not found starts a plain new session', async () => {
    getTrackerTask.mockResolvedValue({ ok: false, error: 'Task not found' });
    mountRoute();
    expect(await firstContext()).not.toContain('Start from this finished task:');
  });
});
