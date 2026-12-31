// A page opened, or a canvas folded or brought back, while the saved canvas is still being read stays so: the late
// answer does not undo it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act } from '@testing-library/react';

let agent = { agentId: 'primary', agentKnown: false };
let reconnectCount = 0;
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ reconnectCount }) }));
vi.mock('../components/ActiveAgentProvider', () => ({ useActiveAgent: () => agent }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock('../lib/api', () => ({ getActivity: async () => ({ ok: true, data: { items: [] } }), getCanvas: vi.fn(), setCanvasStatus: vi.fn(async () => ({ ok: true })) }));

import * as api from '../lib/api';
import { RightDockProvider, useRightDock, type RightDockApi } from '../components/RightDockProvider';

let dock: RightDockApi;
const Probe = () => { dock = useRightDock(); return null; };
const tree = () => <RightDockProvider><Probe /></RightDockProvider>;
const saved = { ok: true, data: { status: 'open', state: { kind: 'canvas', html: '<p>old</p>', title: 'Remembered' } } } as never;
const mine = { kind: 'iframe', title: 'Mine', url: 'https://example.com' } as const;

/** One canvas read per call, each answered when the test says so. */
let answers: Array<(v: never) => void>;
const answer = (v: never = saved) => act(async () => { answers.shift()!(v); });

beforeEach(() => {
  agent = { agentId: 'primary', agentKnown: false };
  reconnectCount = 0;
  answers = [];
  vi.mocked(api.getCanvas).mockImplementation(() => new Promise((r) => { answers.push(r); }) as never);
});

describe('what is opened before the canvas read answers', () => {
  it('stays through the first answer, and through the one for the agent the Dojo then names', async () => {
    const view = render(tree());
    act(() => { dock.open(mine); });
    await answer();
    expect(dock.dock).toMatchObject({ title: 'Mine' });
    agent = { agentId: 'a-1', agentKnown: true };
    view.rerender(tree());
    await answer();
    expect(dock.dock).toMatchObject({ title: 'Mine' });
  });

  it('stays when that read fails', async () => {
    render(tree());
    act(() => { dock.open(mine); });
    await answer({ ok: false, error: 'blip' } as never);
    expect(dock.dock).toMatchObject({ title: 'Mine' });
  });

  it('stays when it is opened while a later read is out, and the next agent still gets its own canvas', async () => {
    agent = { agentId: 'a-1', agentKnown: true };
    const view = render(tree());
    await answer();
    reconnectCount = 1;
    view.rerender(tree());
    act(() => { dock.open(mine); });
    await answer();
    expect(dock.dock).toMatchObject({ title: 'Mine' });
    agent = { agentId: 'a-2', agentKnown: true };
    view.rerender(tree());
    await answer();
    expect(dock.dock).toMatchObject({ title: 'Remembered' });
  });

  it('a canvas folded or brought back while a later read is out stays so', async () => {
    agent = { agentId: 'a-1', agentKnown: true };
    const view = render(tree());
    await answer();
    reconnectCount = 1;
    view.rerender(tree());
    act(() => { dock.close(); });
    await answer();
    expect(dock.dock).toBeNull();
    expect(dock.collapsed).toMatchObject({ title: 'Remembered' });
    reconnectCount = 2;
    view.rerender(tree());
    act(() => { dock.reopen(); });
    await answer({ ok: true, data: { status: 'collapsed', state: { kind: 'canvas', html: '<p>old</p>', title: 'Remembered' } } } as never);
    expect(dock.dock).toMatchObject({ title: 'Remembered' });
  });

  it('a remembered agent that is gone leaves no canvas behind for the main agent', async () => {
    agent = { agentId: 'gone', agentKnown: false };
    const view = render(tree());
    await answer();
    agent = { agentId: 'a-1', agentKnown: true };
    view.rerender(tree());
    await answer({ ok: true, data: null } as never);
    expect(dock.dock).toBeNull();
  });
});
