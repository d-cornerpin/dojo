import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FakeRfb } from './helpers/fake-rfb';
import { WebSocketProvider } from '../hooks/useWebSocket';
import { RightDockProvider, useRightDock } from '../components/RightDockProvider';
import { RightDock } from '../components/RightDock';
import { RecallCanvas } from '../components/RoomTools';
import { getCanvas, setCanvasStatus } from '../lib/api';

vi.mock('@novnc/novnc/core/rfb.js', async () => ({ default: (await import('./helpers/fake-rfb')).FakeRfb }));
vi.mock('../components/ActiveAgentProvider', () => ({ useActiveAgent: () => ({
  agentId: 'helper', agentName: 'Mira', primaryId: 'main', primaryName: 'Kai', agentKnown: true,
}) }));
vi.mock('../lib/api', () => ({
  getToken: () => null, getCanvas: vi.fn(async () => ({ ok: true, data: null })),
  getActivity: async () => ({ ok: true, data: { items: [] } }), setCanvasStatus: vi.fn(), getSavedVncPassword: async () => ({ ok: true, data: { password: null } }),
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
function Room() {
  const { dock, known } = useRightDock();
  return <>{known && <p>Canvas read</p>}<textarea aria-label="Composer" /><RecallCanvas />{dock && <RightDock dock={dock} />}</>;
}
const tree = (show = true) => <WebSocketProvider>{show && <RightDockProvider><Room /></RightDockProvider>}</WebSocketProvider>;
const start = async (show = true) => {
  const view = render(tree(show));
  await act(async () => Socket.last.onopen());
  if (show) await screen.findByText('Canvas read');
  return view;
};
const work = (runId: string, active = true, agentId = 'main', agentName = 'Kai') => act(() => Socket.last.onmessage({
  data: JSON.stringify({ type: 'screen:work', agentId, agentName, runId, active }),
}));
let hidden = false;
const hide = (value: boolean) => {
  hidden = value;
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
};
beforeEach(() => {
  sessionStorage.clear();
  FakeRfb.reset();
  vi.stubGlobal('WebSocket', Socket);
  hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('follows another agent in view-only mode over the same document and leaves typing alone', async () => {
  await start();
  act(() => window.dojoDock!.open({ kind: 'iframe', url: 'about:blank', title: 'Notes' }));
  const frame = screen.getByTitle('Notes');
  const editor = screen.getByLabelText('Composer');
  editor.focus();
  work('one');
  await waitFor(() => expect(FakeRfb.instances).toHaveLength(1));
  expect(screen.getByText('Kai is using the Mac')).toBeTruthy();
  const viewer = FakeRfb.last;
  expect(viewer.viewOnly).toBe(true);
  act(() => viewer.fire('credentialsrequired', { types: ['password'] }));
  expect(screen.getByLabelText('VNC password')).toBeTruthy();
  expect(document.activeElement).toBe(editor);
  work('one', false);
  expect(viewer.disconnected).toBe(true);
  expect(screen.getByTitle('Notes')).toBe(frame);
  expect(setCanvasStatus).not.toHaveBeenCalled();
});

it('says for the first seconds, until he takes control, that the Mac may ask him to sign in', async () => {
  await start();
  work('one');
  await waitFor(() => expect(FakeRfb.instances).toHaveLength(1));
  const line = () => screen.queryByText(/If the Mac shows its login screen/);
  vi.useFakeTimers();
  try {
    expect(line()).toBeNull();
    act(() => { FakeRfb.last.fire('credentialsrequired', { types: ['password'] }); FakeRfb.last.fire('connect'); });
    expect(line()).toBeTruthy();
    act(() => { vi.advanceTimersByTime(15_000); });
    expect(line()).toBeNull();
    act(() => FakeRfb.last.fire('connect'));
    fireEvent.click(screen.getByText('Take control'));
    expect(line()).toBeNull();
    fireEvent.click(screen.getByText('Release control'));
    expect(line()).toBeNull();
  } finally { vi.useRealTimers(); }
});

it('names each agent that gets the Mac, also one that is not the agent on the page', async () => {
  await start();
  work('one');
  expect(screen.getByText('Kai is using the Mac')).toBeTruthy();
  work('one', true, 'other', 'Noor');
  expect(screen.getByText('Noor is using the Mac')).toBeTruthy();
});

it('can dismiss and recall one run, ignores a late end, then follows the next run', async () => {
  await start();
  work('one');
  fireEvent.click(screen.getByLabelText('Close'));
  work('one');
  expect(screen.queryByText('Keep open')).toBeNull();
  fireEvent.click(screen.getByLabelText('Watch Mac'));
  fireEvent.click(screen.getByText('Cancel'));
  work('two');
  work('one', false);
  await waitFor(() => expect(FakeRfb.last).toBeTruthy());
  expect(screen.getByText('Keep open')).toBeTruthy();
  act(() => Socket.last.onclose({ code: 1006 }));
  expect(FakeRfb.last.disconnected).toBe(true);
  expect(screen.queryByText('Keep open')).toBeNull();
});

it('retains the first frame before mount, releases the hidden viewer and resumes only live work', async () => {
  const view = await start(false);
  work('one');
  await act(async () => view.rerender(tree()));
  expect(FakeRfb.instances).toHaveLength(1);
  hide(true);
  expect(FakeRfb.last.disconnected).toBe(true);
  work('two');
  expect(screen.queryByText('Keep open')).toBeNull();
  hide(false);
  await waitFor(() => expect(FakeRfb.instances).toHaveLength(2));
  hide(true);
  work('two', false);
  hide(false);
  expect(screen.queryByText('Keep open')).toBeNull();
});

it('leaves an open editor alone and keeps an explicitly opened screen through the end', async () => {
  await start();
  act(() => window.dojoDock!.open({ kind: 'panel', content: <input aria-label="Mat" /> }));
  const input = screen.getByLabelText('Mat');
  work('one');
  expect(screen.getByLabelText('Mat')).toBe(input);
  expect(screen.queryByText('Keep open')).toBeNull();
  act(() => window.dojoDock!.close());
  expect(screen.getByText('Keep open')).toBeTruthy();
  act(() => window.dojoDock!.open({ kind: 'screen', title: 'Manual' }));
  work('one', false);
  expect(screen.getByText('Manual')).toBeTruthy();
});

it.each(['Keep open', 'Take control'])('%s keeps the same viewer beyond the run', async action => {
  await start();
  work('one');
  await waitFor(() => expect(FakeRfb.instances).toHaveLength(1));
  const viewer = FakeRfb.last;
  act(() => viewer.fire('connect'));
  expect(screen.getByText('Live')).toBeTruthy();
  expect(screen.queryByLabelText('Zoom in')).toBeNull();
  fireEvent.click(screen.getByText(action));
  expect(screen.getByLabelText('Zoom in')).toBeTruthy();
  work('one', false);
  expect(screen.getByText('Connected')).toBeTruthy();
  expect(viewer.viewOnly).toBe(action !== 'Take control');
  expect(viewer.disconnected).toBe(false);
  expect(FakeRfb.instances).toHaveLength(1);
});

it.each(['Keep open', 'Take control'])('%s over an open canvas leaves that canvas as it was, there again after Close', async action => {
  await start();
  act(() => window.dojoDock!.open({ kind: 'iframe', url: 'about:blank', title: 'Notes' }));
  const frame = screen.getByTitle('Notes');
  work('one');
  await waitFor(() => expect(FakeRfb.instances).toHaveLength(1));
  act(() => FakeRfb.last.fire('connect'));
  fireEvent.click(screen.getByText(action));
  work('one', false);
  expect(screen.getByText('Connected')).toBeTruthy();
  expect(getComputedStyle(frame).visibility).toBe('hidden');
  fireEvent.click(screen.getAllByLabelText('Close').at(-1)!);
  expect(FakeRfb.last.disconnected).toBe(true);
  expect(screen.getByTitle('Notes')).toBe(frame);
  expect(getComputedStyle(frame).visibility).not.toBe('hidden');
  expect(setCanvasStatus).not.toHaveBeenCalled();
});

it('keeps the folded canvas available beside Watch Mac', async () => {
  vi.mocked(getCanvas).mockResolvedValueOnce({ ok: true, data: {
    status: 'collapsed', state: { kind: 'iframe', title: 'Notes', url: 'about:blank' },
  } } as never);
  await start();
  work('one');
  fireEvent.click(screen.getByLabelText('Close'));
  fireEvent.click(screen.getByLabelText('Watch Mac or re-open canvas'));
  expect(screen.getByRole('menuitem', { name: /Re-open canvas: Notes/ })).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', { name: /Watch Mac/ }));
  expect(screen.getByText('Keep open')).toBeTruthy();
  work('one', false);
  expect(screen.getByLabelText('Re-open canvas: Notes')).toBeTruthy();
  expect(setCanvasStatus).not.toHaveBeenCalled();
});

it('a dropped connection closes the viewer and a replay respects dismissal for that run', async () => {
  await start();
  work('a');
  await waitFor(() => expect(FakeRfb.instances).toHaveLength(1));
  const reconnect = async () => {
    act(() => Socket.last.onclose({ code: 1006 }));
    act(() => { window.dispatchEvent(new Event('online')); });
    await act(async () => Socket.last.onopen());
    work('a');
  };
  await reconnect();
  await waitFor(() => expect(FakeRfb.instances).toHaveLength(2));
  fireEvent.click(screen.getByLabelText('Close'));
  await reconnect();
  expect(screen.getByLabelText('Watch Mac')).toBeTruthy();
  expect(FakeRfb.instances).toHaveLength(2);
});

it('a view he closed stays closed for that run after a reload of the page', async () => {
  const view = await start();
  work('a');
  fireEvent.click(screen.getByLabelText('Close'));
  view.unmount();
  await start();
  work('a');
  expect(screen.queryByText('Keep open')).toBeNull();
  fireEvent.click(screen.getByLabelText('Watch Mac'));
  expect(screen.getByText('Keep open')).toBeTruthy();
});

it('a view that cannot connect folds, and shows why only when he asks for it', async () => {
  await start();
  work('a');
  await waitFor(() => expect(FakeRfb.instances).toHaveLength(1));
  act(() => FakeRfb.last.fire('disconnect', { clean: false }));
  expect(screen.queryByText('Keep open')).toBeNull();
  fireEvent.click(screen.getByLabelText('Watch Mac'));
  await waitFor(() => expect(FakeRfb.instances).toHaveLength(2));
  act(() => FakeRfb.last.fire('disconnect', { clean: false }));
  expect(screen.getByText('The connection closed before login.')).toBeTruthy();
});
