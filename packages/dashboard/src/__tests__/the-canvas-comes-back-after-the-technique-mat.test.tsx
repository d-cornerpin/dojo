import { act, render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ reconnectCount: 0 }) }));
vi.mock('../components/ActiveAgentProvider', () => ({ useActiveAgent: () => ({ agentId: 'a-1' }) }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ error: vi.fn() }) }));
const getCanvas = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({ getActivity: async () => ({ ok: true, data: { items: [] } }), getCanvas, setCanvasStatus: vi.fn() }));

import { RightDockProvider, useRightDock, type RightDockApi } from '../components/RightDockProvider';

let dock: RightDockApi;
const Probe = () => { dock = useRightDock(); return null; };

it.each(['open', 'collapsed'] as const)('keeps a canvas that was %s to come back to', async (status) => {
  getCanvas.mockResolvedValue({ ok: true, data: { status, state: { kind: 'canvas', html: '<p>doc</p>', title: 'Minutes' } } });
  render(<RightDockProvider><Probe /></RightDockProvider>);
  await waitFor(() => expect(dock.dock ?? dock.collapsed).toBeTruthy());
  act(() => dock.open({ kind: 'panel', content: null }));
  act(() => dock.close());
  expect(dock.dock).toBeNull();
  expect(dock.collapsed?.title).toBe('Minutes');
});
