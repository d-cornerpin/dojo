import { StrictMode } from 'react';
import { expect, it, vi, beforeEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';

let currentAgent = 'a-1';
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ reconnectCount: 0 }) }));
vi.mock('../components/ActiveAgentProvider', () => ({ useActiveAgent: () => ({ agentId: currentAgent, agentKnown: true }) }));
vi.mock('../lib/api', () => ({ getActivity: async () => ({ ok: true, data: { items: [] } }), getCanvas: vi.fn(), setCanvasStatus: vi.fn() }));

import * as api from '../lib/api';
import { RightDockProvider, useRightDock, type RightDockApi } from '../components/RightDockProvider';

let dock: RightDockApi;
const Probe = () => { dock = useRightDock(); return null; };
const tree = () => <RightDockProvider><Probe /></RightDockProvider>;
const canvas = (title: string) => ({ ok: true, data: { status: 'open', state: { kind: 'canvas', html: '<p>x</p>', title } } }) as never;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

beforeEach(() => { currentAgent = 'a-1'; vi.mocked(api.getCanvas).mockReset(); });

it.each([
  ['an agent with no canvas is offered none', { ok: true, data: null } as never, undefined],
  ['an agent with its own is offered its own', canvas('Theirs'), 'Theirs'],
  ['an agent whose canvas cannot be read is offered none', { ok: false, error: 'blip' } as never, undefined],
])('under a shared screen, %s', async (_what, answer, title) => {
  vi.mocked(api.getCanvas).mockResolvedValue(canvas('Mine'));
  const view = render(tree());
  await flush();
  act(() => dock.open({ kind: 'screen' }));
  vi.mocked(api.getCanvas).mockResolvedValue(answer);
  currentAgent = 'a-2';
  view.rerender(tree());
  await flush();
  expect(dock.dock?.kind).toBe('screen');
  act(() => dock.close());
  expect(dock.dock?.title).toBe(title);
  expect(dock.collapsed).toBeNull();
});

// A Dojo run from source runs state updaters twice.
it('shows the open canvas again when the screen opened over it is closed', async () => {
  vi.mocked(api.getCanvas).mockResolvedValue(canvas('Mine'));
  render(<StrictMode>{tree()}</StrictMode>);
  await flush();
  act(() => dock.open({ kind: 'screen' }));
  act(() => dock.close());
  expect(dock.dock?.title).toBe('Mine');
});

it('has the canvas button when its answer comes while another dock stands', async () => {
  let answer!: (v: never) => void;
  vi.mocked(api.getCanvas).mockReturnValue(new Promise((r) => { answer = r; }));
  render(tree());
  act(() => dock.open({ kind: 'panel', content: null }));
  await act(async () => answer(canvas('Mine')));
  await waitFor(() => expect(dock.collapsed?.title).toBe('Mine'));   // its button stands while the panel does
  act(() => dock.close());
  expect(dock.collapsed?.title).toBe('Mine');
});
