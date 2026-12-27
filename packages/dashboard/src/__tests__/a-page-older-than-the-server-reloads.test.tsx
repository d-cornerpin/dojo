// After an update, a page left open on another device reloads when it reaches the new version.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { WebSocketProvider } from '../hooks/useWebSocket';
import { ToastProvider } from '../hooks/useToast';
import { SystemRestartOverlay } from '../App';
import { FakeSocket } from './helpers/fake-socket';

const server = vi.hoisted(() => ({ version: '1.0.0' }));
vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  getVersion: vi.fn(async () => ({ ok: true, data: { version: server.version, episode: null } })),
}));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** The socket drops and, a second later, the server answers again. */
const comeBack = async () => {
  act(() => FakeSocket.last().drop());
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  await act(async () => { FakeSocket.last().open(); });
};

describe('a reconnect', () => {
  it('reloads the page only when the server is another version', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    const reload = vi.fn();
    vi.stubGlobal('location', { protocol: 'http:', host: 'dojo.example.com', reload });
    render(<WebSocketProvider><ToastProvider><SystemRestartOverlay /></ToastProvider></WebSocketProvider>);
    await act(async () => { FakeSocket.last().open(); });
    await comeBack();
    expect(reload).not.toHaveBeenCalled();
    server.version = '1.1.0';
    await comeBack();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
