import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BrowserPanel, pointInFrame } from '../components/BrowserPanel';
import { FileChip } from '../components/AttachmentChips';
import * as api from '../lib/api';
vi.mock('../lib/api', () => ({ request: vi.fn(), requestRaw: vi.fn() }));
vi.mock('../components/RightDockProvider', () => ({ useRightDock: () => ({ close: vi.fn() }) }));
const state = {
  enabled: true,
  agent: 'main',
  active: true,
  site: 'https://fixture.test',
  paused: false,
  open: true,
  accounts: [],
  selected: null,
};
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
it('maps CSS points from the painted image and rejects the surrounding margins', () => {
  const rect = { left: 50, top: 10, width: 200, height: 100 };
  expect(pointInFrame(150, 35, rect)).toEqual({ x: 0.5, y: 0.25 });
  expect(pointInFrame(45, 35, rect)).toBeNull();
  expect(pointInFrame(100, 112, rect)).toBeNull();
});
it('does not take control by itself and unmount disconnects without handing the tab back', async () => {
  const calls: string[] = [];
  vi.mocked(api.request).mockImplementation(async (url, init) => {
    if (url.endsWith('status')) return { ok: true, data: state };
    const body = JSON.parse(String(init?.body));
    calls.push(body);
    return { ok: true, data: { id: 'viewer' } };
  });
  vi.mocked(api.requestRaw).mockResolvedValue({ ok: true, response: new Response(null, { status: 204 }) });
  const panel = render(<BrowserPanel agentId="main" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Take over' }));
  await screen.findByText('You’re in control');
  expect(calls).toEqual([{ op: 'connect', take: true }]);
  panel.unmount();
  await waitFor(() => expect(calls).toContainEqual({ op: 'leave', id: 'viewer', resume: false }));
});
it('only returns control on explicit request', async () => {
  const calls: unknown[] = [];
  vi.mocked(api.request).mockImplementation(async (url, init) => {
    if (url.endsWith('status')) return { ok: true, data: { ...state, paused: true } };
    calls.push(JSON.parse(String(init?.body)));
    return { ok: true, data: { id: 'owner' } };
  });
  vi.mocked(api.requestRaw).mockResolvedValue({ ok: true, response: new Response(null, { status: 204 }) });
  render(<BrowserPanel agentId="main" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Take over' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Return to agent' }));
  await screen.findByText(/Control returned/);
  expect(calls).toContainEqual({ op: 'leave', id: 'owner', resume: true });
});
it('tells the owner when sign-ins could not be saved', async () => {
  const signInProblem = 'Sign-ins could not be saved. Check disk space and the Dojo key.';
  vi.mocked(api.request).mockResolvedValue({ ok: true, data: { ...state, signInProblem } });
  render(<BrowserPanel agentId="main" />);
  expect((await screen.findByText(signInProblem)).getAttribute('role')).toBe('status');
});
it('finishes queued input in order before returning control', async () => {
  const seen: string[] = [];
  let finish!: () => void;
  const first = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL() {
        return 'blob:preview';
      }
      static revokeObjectURL() {}
    },
  );
  vi.stubGlobal(
    'Image',
    class {
      decode() {
        return Promise.resolve();
      }
    },
  );
  vi.mocked(api.request).mockImplementation(async (url, init) => {
    if (url.endsWith('status')) return { ok: true, data: state };
    const a = JSON.parse(String(init?.body));
    if (a.op === 'input') {
      seen.push(a.event.key);
      if (a.seq === 1) await first;
    }
    if (a.op === 'leave') seen.push(a.resume ? 'return' : 'disconnect');
    return { ok: true, data: { id: 'active' } };
  });
  vi.mocked(api.requestRaw).mockImplementation(async () => ({
    ok: true,
    response: new Response('sample', {
      headers: { 'content-type': 'image/jpeg', 'X-View-Seq': '1', 'X-View-Epoch': '0' },
    }),
  }));
  render(<BrowserPanel agentId="main" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Take over' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Tab' }));
  fireEvent.click(screen.getByRole('button', { name: 'Enter' }));
  fireEvent.click(screen.getByRole('button', { name: 'Return to agent' }));
  await waitFor(() => expect(seen).toEqual(['Tab']));
  finish();
  await screen.findByText(/Control returned/);
  expect(seen).toEqual(['Tab', 'Enter', 'return']);
});
it('uses the active controller ticket to switch sign-in tabs and retires it on return', async () => {
  const calls: unknown[] = [];
  vi.mocked(api.request).mockImplementation(async (url, init) => {
    if (url.endsWith('status'))
      return {
        ok: true,
        data: {
          ...state,
          paused: true,
          current: 't1',
          tabs: [
            { id: 't1', site: state.site },
            { id: 't2', site: 'https://id.example' },
          ],
        },
      };
    const msg = JSON.parse(String(init?.body));
    calls.push(msg);
    return { ok: true, data: { id: msg.op === 'connect' ? 'one' : 'two' } };
  });
  vi.mocked(api.requestRaw).mockResolvedValue({ ok: true, response: new Response(null, { status: 204 }) });
  render(<BrowserPanel agentId="main" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Take over' }));
  fireEvent.change(await screen.findByRole('combobox', { name: 'Open tab' }), { target: { value: 't2' } });
  await waitFor(() => expect(calls).toContainEqual({ op: 'switch', id: 'one', tab: 't2' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Return to agent' }));
  await screen.findByText(/Control returned/);
  expect(calls).toContainEqual({ op: 'leave', id: 'two', resume: true });
});
it('opens only a current Activity invitation and confirms the automatic continuation', async () => {
  const calls: unknown[] = [];
  vi.mocked(api.request).mockImplementation(async (url, init) => {
    if (url.endsWith('status'))
      return { ok: true, data: { ...state, paused: true, request: { id: 'live', reason: 'Choose a train.' } } };
    const body = JSON.parse(String(init?.body));
    calls.push(body);
    return { ok: true, data: body.op === 'leave' ? { continued: true } : { id: 'device' } };
  });
  vi.mocked(api.requestRaw).mockResolvedValue({ ok: true, response: new Response(null, { status: 204 }) });
  const old = render(<BrowserPanel agentId="main" invitation="old" />);
  await screen.findByText(/no longer waiting/);
  expect(calls).toHaveLength(0);
  old.unmount();
  render(<BrowserPanel agentId="main" invitation="live" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Return to agent' }));
  await screen.findByText(/agent can continue/);
  expect(calls).toEqual([
    { op: 'connect', take: true, request: 'live' },
    { op: 'leave', id: 'device', resume: true },
  ]);
});
it('resumes the same takeover after both visibility and page hide events', async () => {
  const calls: unknown[] = [];
  vi.mocked(api.request).mockImplementation(async (url, init) => {
    if (url.endsWith('status')) return { ok: true, data: state };
    const body = JSON.parse(String(init?.body));
    calls.push(body);
    return { ok: true, data: { id: 'phone' } };
  });
  vi.mocked(api.requestRaw).mockResolvedValue({ ok: true, response: new Response(null, { status: 204 }) });
  render(<BrowserPanel agentId="main" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Take over' }));
  await screen.findByRole('button', { name: 'Return to agent' });
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  try {
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(window, new Event('pagehide'));
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(calls).toContainEqual({ op: 'connect', take: true, recover: 'phone' }));
    expect(calls).not.toContainEqual({ op: 'leave', id: 'phone', resume: true });
  } finally {
    hidden.mockRestore();
  }
});
it('uses the authenticated file endpoint and makes missing attachments explicit', async () => {
  vi.mocked(api.requestRaw).mockResolvedValue({ ok: false, error: 'Missing' });
  render(
    <FileChip
      att={{
        path: '/uploads/main/123_trip.pdf',
        filename: 'trip.pdf',
        fileId: 'f',
        category: 'file',
        mimeType: 'application/pdf',
        size: 123,
      }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Download trip.pdf' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(api.requestRaw).toHaveBeenCalledWith('/upload/file/main/123_trip.pdf', { cache: 'no-store' });
});
