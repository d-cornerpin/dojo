// The orb's project read asks the server for the active projects only.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act } from '@testing-library/react';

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

const projects = api.getProjects as unknown as ReturnType<typeof vi.fn>;
const Probe = () => { useOrbActivity('a1'); return null; };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => {
  state.orb = mk();
  resetFrames();
  vi.clearAllMocks();
  (api.listActiveGenerationJobs as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, data: [] });
  (api.getAgents as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, data: [] });
  (api.getSetting as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (key: string) => ({ ok: true, data: { key, value: null } }));
  resetEngineRoleIds();
  projects.mockResolvedValue({ ok: true, data: [] });
});

describe('the orb asks only for active projects', () => {
  it('asks for the active projects on mount', async () => {
    render(<Probe />);
    await settle();
    expect(projects).toHaveBeenCalled();
    for (const c of projects.mock.calls) expect(c[0]).toBe('active');
  });

  it('asks again for the active projects after a task frame', async () => {
    render(<Probe />);
    await settle();
    const before = projects.mock.calls.length;
    act(() => emitFrame('tracker:task_updated', {}));
    await settle();
    expect(projects.mock.calls.length).toBeGreaterThan(before);
    for (const c of projects.mock.calls) expect(c[0]).toBe('active');
  });
});
