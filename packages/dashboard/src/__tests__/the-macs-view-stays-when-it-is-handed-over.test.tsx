// The view that opened by itself stays when the agent's work ends with the Mac handed to him, and folds by the usual rule after.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FakeRfb } from './helpers/fake-rfb';
import { WebSocketProvider } from '../hooks/useWebSocket';
import { ToastProvider } from '../hooks/useToast';
import { ActivityProvider } from '../components/ActivityProvider';
import { RightDockProvider, useRightDock } from '../components/RightDockProvider';
import { RightDock } from '../components/RightDock';
import { RecallCanvas } from '../components/RoomTools';

const server = vi.hoisted(() => ({ yours: [] as object[] }));
vi.mock('@novnc/novnc/core/rfb.js', async () => ({ default: (await import('./helpers/fake-rfb')).FakeRfb }));
vi.mock('../components/ActiveAgentProvider', () => ({ useActiveAgent: () => ({
  agentId: 'main', agentName: 'Kai', primaryId: 'main', primaryName: 'Kai', agentKnown: true,
}) }));
vi.mock('../lib/api', () => ({
  getToken: () => null, getCanvas: async () => ({ ok: true, data: null }), setCanvasStatus: vi.fn(),
  getSavedVncPassword: async () => ({ ok: true, data: { password: null } }), markActivitySeen: vi.fn(),
  getActivitySummary: async () => ({ ok: true, data: { unread: 0, welcome: [], through: null } }),
  getActivity: async () => ({ ok: true, data: { items: server.yours } }),
  returnMac: async () => ({ ok: true, data: {} }),
}));

class Socket {
  static OPEN = 1;
  static last: Socket;
  readyState = 1;
  constructor() { Socket.last = this; }
  onopen() {}
  onclose(_e: { code: number }) {}
  onmessage(_e: { data: string }) {}
  close() {}
}
const say = (event: object) => act(async () => Socket.last.onmessage({ data: JSON.stringify(event) }));
const work = (runId: string, active = true) => say({ type: 'screen:work', agentId: 'main', agentName: 'Kai', runId, active });
/** What the Dojo answers from now on: this agent has handed him the Mac, or no one has. */
const handOver = async (agentId: string | null) => {
  server.yours = agentId ? [{ id: 'm1', agentId, agentName: 'Kai', seen: true, mac: { live: true } }] : [];
  await say({ type: 'activity:changed' });
};
function Room() {
  const { dock } = useRightDock();
  return <><RecallCanvas />{dock && <RightDock dock={dock} />}</>;
}
const viewStands = () => !!FakeRfb.instances.at(-1) && !FakeRfb.last.disconnected;
const watching = async () => {
  render(<ToastProvider><WebSocketProvider><ActivityProvider><RightDockProvider><Room /></RightDockProvider></ActivityProvider></WebSocketProvider></ToastProvider>);
  await act(async () => Socket.last.onopen());
  await work('one');
  await waitFor(() => expect(FakeRfb.instances).toHaveLength(1));
  act(() => FakeRfb.last.fire('connect'));
};
beforeEach(() => { sessionStorage.clear(); FakeRfb.reset(); server.yours = []; vi.stubGlobal('WebSocket', Socket); });
afterEach(() => { vi.unstubAllGlobals(); });

it('stays as the hand-over\'s view, also through control and Return, and folds when the agent\'s next work ends', async () => {
  await watching();
  await handOver('main');
  await work('one', false);
  expect(viewStands()).toBe(true);
  expect(screen.queryByText('Kai is using the Mac')).toBeNull();
  fireEvent.click(screen.getByText('Take control'));
  fireEvent.click(screen.getByText('Return to agent'));
  await handOver(null);
  expect(screen.queryByText('Return to agent')).toBeNull();
  expect(viewStands()).toBe(true);
  await work('two');
  expect(screen.getByText('Kai is using the Mac')).toBeTruthy();
  expect(FakeRfb.instances).toHaveLength(1);   // the same view all along
  await work('two', false);
  expect(viewStands()).toBe(false);
});

it.each([['nobody', null], ['another agent', 'helper']])('folds as ever when %s has handed him the Mac', async (_who, agentId) => {
  await watching();
  await handOver(agentId);
  await work('one', false);
  expect(viewStands()).toBe(false);
});

it.each(['before', 'after'])('closed by him %s the work ended, it stays closed', async (when) => {
  await watching();
  await handOver('main');
  if (when === 'after') await work('one', false);
  fireEvent.click(screen.getByLabelText('Close'));
  if (when === 'before') await work('one', false);
  expect(viewStands()).toBe(false);
  await handOver('main');
  expect(viewStands()).toBe(false);
  expect(screen.queryByLabelText('Watch Mac')).toBeNull();
  await work('one');
  expect(viewStands()).toBe(false);
});

it('kept open during the work and closed by him in the hand-over, it stays closed for that request', async () => {
  await watching();
  fireEvent.click(screen.getByText('Keep open'));
  await handOver('main');
  await work('one', false);
  expect(viewStands()).toBe(true);
  fireEvent.click(screen.getByLabelText('Close'));
  await work('one');
  expect(viewStands()).toBe(false);
});

it('gives way to a page he opens in the hand-over', async () => {
  await watching();
  await handOver('main');
  await work('one', false);
  act(() => window.dojoDock!.open({ kind: 'iframe', url: 'about:blank', title: 'Notes' }));
  expect(viewStands()).toBe(false);
  expect(getComputedStyle(screen.getByTitle('Notes')).visibility).not.toBe('hidden');
});
