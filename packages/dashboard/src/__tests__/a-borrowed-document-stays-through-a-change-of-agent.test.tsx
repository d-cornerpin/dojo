import { expect, it, vi } from 'vitest';
import { render, act } from '@testing-library/react';

let currentAgent = 'a-1';
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ reconnectCount: 0 }) }));
vi.mock('../components/ActiveAgentProvider', () => ({ useActiveAgent: () => ({ agentId: currentAgent }) }));
vi.mock('../lib/api', () => ({ getActivity: async () => ({ ok: true, data: { items: [] } }), getCanvas: vi.fn(), setCanvasStatus: vi.fn(async () => ({ ok: true })) }));

import * as api from '../lib/api';
import { RightDockProvider, useRightDock, type RightDockApi } from '../components/RightDockProvider';

let dock: RightDockApi;
const Probe = () => { dock = useRightDock(); return null; };
const tree = () => <RightDockProvider><Probe /></RightDockProvider>;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

it('keeps a file opened from a message on screen, and closing it leaves the new agent’s canvas as it was', async () => {
  vi.mocked(api.getCanvas).mockResolvedValue({ ok: true, data: null } as never);
  const view = render(tree());
  await flush();
  act(() => dock.open({ kind: 'canvas', title: 'Itinerary', url: '/api/upload/download/f1?inline=1', borrowed: true }));
  vi.mocked(api.getCanvas).mockResolvedValue({ ok: true, data: { status: 'open', state: { kind: 'canvas', html: '<p>x</p>', title: 'Theirs' } } } as never);
  currentAgent = 'a-2';
  view.rerender(tree());
  await flush();
  expect(dock.dock?.title).toBe('Itinerary');
  act(() => dock.close());
  expect(api.setCanvasStatus).not.toHaveBeenCalled();
  expect(dock.dock).toBeNull();
  expect(dock.collapsed?.title).toBe('Theirs');
});
