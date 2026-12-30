import { expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ reconnectCount: 0 }) }));
vi.mock('../components/ActiveAgentProvider', () => ({ useActiveAgent: () => ({ agentId: 'main' }) }));
vi.mock('../lib/api', () => ({ getActivity: async () => ({ ok: true, data: { items: [] } }), getCanvas: vi.fn(async () => ({ ok: true, data: null })), setCanvasStatus: vi.fn(async () => ({ ok: true })) }));

import { AttachmentChips } from '../components/AttachmentChips';
import { RightDockProvider, useRightDock, type RightDockApi } from '../components/RightDockProvider';

let dock: RightDockApi;
const Probe = () => { dock = useRightDock(); return null; };

it('opens the file the owner pressed, while a canvas the agent opens waits behind the browser', async () => {
  const file = { fileId: 'f1', filename: 'trip.html', mimeType: 'text/html', size: 9, path: '/uploads/trip.html', category: 'file' as const, openInCanvas: true };
  render(<RightDockProvider><Probe /><AttachmentChips attachments={[file]} /></RightDockProvider>);
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  act(() => dock.open({ kind: 'browser', agentId: 'main' }));
  act(() => dock.open({ kind: 'canvas', title: 'Theirs', html: '<p>x</p>' }));
  expect(dock.dock?.kind).toBe('browser');
  fireEvent.click(screen.getByRole('button', { name: /Open in canvas/ }));
  expect(dock.dock?.title).toBe('trip.html');
  expect(dock.collapsed?.title).toBe('Theirs');
});
