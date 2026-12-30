// X connection drops and returns, Chat asks again: replies and the working/idle
// state sent in the gap were lost. The shared reconnect signal (`reconnectCount`) drives it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { StrictMode, type ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  (globalThis as { __toastStub?: typeof stub }).__toastStub = stub;
  return {
    useToast: () => stub.value,
    ToastProvider: ({ children }: { children: ReactElement }) => children,
  };
});

import * as api from '../lib/api';
import { AuthProvider } from '../hooks/useAuth';
import { Chat } from '../pages/Chat';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';

const AGENT = 'primary';
const shell = (page: ReactElement) => (
  <MemoryRouter>
    <AuthProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider>{page}</TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></AuthProvider>
  </MemoryRouter>
);


const toasts = () => (globalThis as unknown as { __toastStub: { calls: Array<{ level: string; message: string }> } }).__toastStub.calls;
const history = () =>
  vi.mocked(api).getChatHistory.mockImplementation((async () => ({ ok: true, data: [] })) as unknown as typeof api.getChatHistory);
const agent = () =>
  vi.mocked(api).getAgent.mockResolvedValue({
    ok: true, data: { id: AGENT, name: 'Agent', status: 'idle', inFlight: { turn: 0, background: 0 } },
  } as unknown as Awaited<ReturnType<typeof api.getAgent>>);
const typeAndSend = async (text: string) => {
  const box = await screen.findByPlaceholderText('Message the Dojo');
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: 'Enter' });
};

beforeEach(() => { resetFrames(); toasts().length = 0; vi.mocked(api).getCanvas.mockResolvedValue({ ok: true, data: null } as never); });
afterEach(() => { vi.resetAllMocks(); });

const box = () => screen.getByPlaceholderText('Message the Dojo') as HTMLTextAreaElement;
const errorToast = () => toasts().find((t) => t.level === 'error')!.message;

describe('a refused chat message', () => {
  it('leaves no sent bubble, puts the text back in the box, and the toast says so without the text', async () => {
    history(); agent();
    vi.mocked(api).sendMessage.mockResolvedValue({ ok: false, error: 'Agent is terminated', status: 400 } as never);
    render(shell(<Chat />));
    await typeAndSend('hello there');
    await waitFor(() => expect(toasts().some((t) => t.level === 'error')).toBe(true));
    expect(errorToast()).toContain('Agent is terminated');
    expect(errorToast()).toContain('not sent');
    expect(errorToast()).toContain('back in the box');
    expect(errorToast()).not.toContain('hello there');
    expect(screen.queryByText('hello there', { selector: ':not(textarea)' })).toBeNull();
    await waitFor(() => expect(box().value).toBe('hello there'));
  });

  it('attachments come back too and go out with the resend', async () => {
    history(); agent();
    const att = { fileId: 'f1', filename: 'notes.txt', mimeType: 'text/plain', size: 3, path: '/x/notes.txt', category: 'text' };
    vi.mocked(api).uploadFiles.mockResolvedValue({ ok: true, data: [att] } as never);
    vi.mocked(api).sendMessage.mockResolvedValueOnce({ ok: false, error: 'Agent is terminated', status: 400 } as never);
    const { container } = render(shell(<Chat />));
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['abc'], 'notes.txt', { type: 'text/plain' })] } });
    await typeAndSend('see file');
    await waitFor(() => expect(box().value).toBe('see file'));
    await screen.findByLabelText('Remove notes.txt');
    vi.mocked(api).sendMessage.mockResolvedValueOnce({ ok: true, data: {} } as never);
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(vi.mocked(api).sendMessage).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api).sendMessage.mock.calls[1][2]).toEqual([att]);
  });

  it('keeps what he typed since: the refused message goes back above it, whole', async () => {
    history(); agent();
    let refuse: (v: unknown) => void = () => {};
    vi.mocked(api).sendMessage.mockReturnValue(new Promise((r) => { refuse = r; }) as never);
    const long = 'abc '.repeat(60);
    render(shell(<Chat />));
    await typeAndSend(long);
    await waitFor(() => expect(vi.mocked(api).sendMessage).toHaveBeenCalled());
    fireEvent.change(box(), { target: { value: 'something new' } });
    await act(async () => { refuse({ ok: false, error: 'Agent is terminated', status: 400 }); });
    await waitFor(() => expect(toasts().some((t) => t.level === 'error')).toBe(true));
    expect(box().value).toBe(`${long.trim()}\n\nsomething new`);
    expect(errorToast()).toContain('back in the box');
  });

  it('two messages refused while files upload both come back, once, in the order sent', async () => {
    history(); agent();
    const refuse: Array<(v: unknown) => void> = [];
    vi.mocked(api).sendMessage.mockImplementation((() => new Promise((r) => { refuse.push(r); })) as never);
    let uploaded: (v: unknown) => void = () => {};
    vi.mocked(api).uploadFiles.mockReturnValue(new Promise((r) => { uploaded = r; }) as never);
    const { container } = render(<StrictMode>{shell(<Chat />)}</StrictMode>);
    await typeAndSend('first words');
    await typeAndSend('second words');
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'n.txt')] } });
    await typeAndSend('third with a file');
    await act(async () => { refuse[0]({ ok: false, error: 'busy', status: 400 }); });
    await act(async () => { refuse[1]({ ok: false, error: 'busy', status: 400 }); });
    await act(async () => { uploaded({ ok: false, error: 'upload broke' }); });
    await waitFor(() => expect(box().value).toBe('first words\n\nsecond words\n\nthird with a file'));
  });

  it('a sent message keeps its bubble', async () => {
    history(); agent();
    vi.mocked(api).sendMessage.mockResolvedValue({ ok: true, data: {} } as never);
    render(shell(<Chat />));
    await typeAndSend('hello there');
    await waitFor(() => expect(screen.queryByText('hello there')).not.toBeNull());
    expect(toasts().some((t) => t.level === 'error')).toBe(false);
  });
});
