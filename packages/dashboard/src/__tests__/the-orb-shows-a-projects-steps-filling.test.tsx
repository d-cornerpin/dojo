// While the viewed agent works a project's step, the orb's task sign shows it with a line filled to its done share.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';

const mk = vi.hoisted(() => () => ({ startTask: vi.fn(), endTask: vi.fn(), setEmotion: vi.fn() }));
const state = vi.hoisted(() => ({ orb: null as unknown as { startTask: ReturnType<typeof vi.fn>; endTask: ReturnType<typeof vi.fn>; setEmotion: ReturnType<typeof vi.fn> } }));
vi.mock('../components/orb/OrbProvider', () => ({ useDojoOrb: () => state.orb }));
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
vi.mock('../lib/api', () => ({
  listActiveGenerationJobs: vi.fn(),
  getAgents: vi.fn(),
  getSetting: vi.fn(),
  getProjects: vi.fn(),
  getProject: vi.fn(),
}));

import * as api from '../lib/api';
import { useOrbActivity } from '../components/orb/useOrbActivity';
import { resetEngineRoleIds } from '../lib/engine-role-ids';
import { emitFrame, resetFrames } from './helpers/frames';

const jobs = api.listActiveGenerationJobs as unknown as ReturnType<typeof vi.fn>;
const agents = api.getAgents as unknown as ReturnType<typeof vi.fn>;
const getSetting = api.getSetting as unknown as ReturnType<typeof vi.fn>;
const projects = api.getProjects as unknown as ReturnType<typeof vi.fn>;
const project = api.getProject as unknown as ReturnType<typeof vi.fn>;
const Probe = ({ working = true }) => { useOrbActivity('a1', working); return null; };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

const P1 = { id: 'p1', status: 'active', workerId: 'a1', createdBy: 'a1', updatedAt: '2026-12-01 10:00:00' };
const counts = (over: Record<string, number> = {}, steps: object[] = [{ status: 'in_progress', assignedTo: 'a1' }]) => ({
  tasks: steps,
  taskCounts: { pending: 2, inProgress: 1, handedIn: 0, sentBack: 0, complete: 2, blocked: 0, failed: 0, cancelled: 0, ...over },
});
const projectCalls = () => state.orb.startTask.mock.calls.filter((c) => c[0] === 'project');

beforeEach(() => {
  state.orb = mk();
  resetFrames();
  vi.clearAllMocks();
  jobs.mockResolvedValue({ ok: true, data: [] });
  agents.mockResolvedValue({ ok: true, data: [] });
  getSetting.mockImplementation(async (key: string) => ({ ok: true, data: { key, value: null } }));
  resetEngineRoleIds();
  projects.mockResolvedValue({ ok: true, data: [P1] });
  project.mockResolvedValue({ ok: true, data: counts() });
});

describe('the orb shows a project\'s steps filling', () => {
  it('fills the line to 2 of 5 done', async () => {
    render(<Probe />);
    await waitFor(() => expect(state.orb.startTask).toHaveBeenCalledWith('project', { progress: 0.4 }));
  });

  it('shows the owner\'s dashboard project its agent works', async () => {
    projects.mockResolvedValue({ ok: true, data: [{ ...P1, createdBy: 'user' }] });
    render(<Probe />);
    await waitFor(() => expect(state.orb.startTask).toHaveBeenCalledWith('project', { progress: 0.4 }));
  });

  it('fills 60 of 62 almost to the end', async () => {
    project.mockResolvedValue({ ok: true, data: counts({ pending: 0, inProgress: 2, complete: 60 }) });
    render(<Probe />);
    await waitFor(() => expect(projectCalls().at(-1)?.[1].progress).toBeCloseTo(60 / 62));
  });

  it('restarts the line at the new fill when a step finishes', async () => {
    render(<Probe />);
    await waitFor(() => expect(projectCalls()).toHaveLength(1));
    project.mockResolvedValue({ ok: true, data: counts({ pending: 1, complete: 3 }) });
    act(() => emitFrame('tracker:task_updated', {}));
    await waitFor(() => expect(state.orb.startTask).toHaveBeenLastCalledWith('project', { progress: 0.6 }));
  });

  it('gives way to a media job', async () => {
    jobs.mockResolvedValue({ ok: true, data: [{ id: 'j1', kind: 'image' }] });
    render(<Probe />);
    await waitFor(() => expect(state.orb.startTask).toHaveBeenCalledWith('image', expect.anything()));
    expect(projectCalls()).toHaveLength(0);
  });

  it('shows nothing for another agent\'s project', async () => {
    projects.mockResolvedValue({ ok: true, data: [{ ...P1, workerId: 'a2' }] });
    render(<Probe />);
    await settle();
    expect(projectCalls()).toHaveLength(0);
  });

  it('shows nothing while no step is in progress', async () => {
    project.mockResolvedValue({ ok: true, data: counts({ inProgress: 0 }, [{ status: 'on_deck' }]) });
    render(<Probe />);
    await settle();
    expect(projectCalls()).toHaveLength(0);
  });

  it('shows nothing when every open step is held, though the agent works', async () => {
    const held = { status: 'in_progress', assignedTo: 'a1', hold: 'paused' };
    project.mockResolvedValue({ ok: true, data: counts({ pending: 0, inProgress: 3, complete: 1 }, [{ status: 'complete' }, held, { ...held, hold: 'blocked' }, { status: 'in_progress', assignedTo: 'a1', isPaused: true }]) });
    render(<Probe />);
    await settle();
    expect(projectCalls()).toHaveLength(0);
  });

  it('shows the older project being worked when a newer one is wholly held', async () => {
    projects.mockResolvedValue({ ok: true, data: [{ ...P1, id: 'old' }, { ...P1, id: 'new', updatedAt: '2026-12-02 10:00:00' }] });
    project.mockImplementation(async (id: string) => ({ ok: true, data: id === 'new'
      ? counts({ complete: 0 }, [{ status: 'in_progress', assignedTo: 'a1', hold: 'paused' }]) : counts() }));
    render(<Probe />);
    await waitFor(() => expect(state.orb.startTask).toHaveBeenLastCalledWith('project', { progress: 0.4 }));
  });

  it('shows nothing for a step another agent holds', async () => {
    project.mockResolvedValue({ ok: true, data: counts({}, [{ status: 'in_progress', assignedTo: 'helper' }]) });
    render(<Probe />);
    await settle();
    expect(projectCalls()).toHaveLength(0);
  });

  it('shows the sign only while the agent is at work, and again when it goes on', async () => {
    const view = render(<Probe working={false} />);
    await settle();
    expect(projectCalls()).toHaveLength(0);
    view.rerender(<Probe />);
    await waitFor(() => expect(state.orb.startTask).toHaveBeenLastCalledWith('project', { progress: 0.4 }));
    view.rerender(<Probe working={false} />);
    await waitFor(() => expect(state.orb.endTask).toHaveBeenCalledTimes(1));
    view.rerender(<Probe />);
    await waitFor(() => expect(projectCalls()).toHaveLength(2));
  });

  it('ends the sign when the project closes', async () => {
    render(<Probe />);
    await waitFor(() => expect(projectCalls()).toHaveLength(1));
    projects.mockImplementation(async (status?: string) => ({ ok: true, data: [{ ...P1, status: 'complete' }].filter((p) => !status || p.status === status) }));
    act(() => emitFrame('tracker:project_updated', {}));
    await waitFor(() => expect(state.orb.endTask).toHaveBeenCalled());
  });
});
