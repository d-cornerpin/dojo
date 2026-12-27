// A Dojo that is gone is said once, after ten seconds; coming back on screen tries at once.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { WebSocketProvider } from '../hooks/useWebSocket';
import { ToastProvider, useToast } from '../hooks/useToast';
import { SystemRestartOverlay } from '../App';
import { FakeSocket } from './helpers/fake-socket';

vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  getVersion: vi.fn(async () => ({ ok: true, data: { version: '1.0.0', episode: null } })),
}));

const Notices = () => <ul>{useToast().toasts.map((t) => <li key={t.id}>{t.level}: {t.message}</li>)}</ul>;
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('the Dojo cannot be reached', () => {
  it('says so once, takes it back when the Dojo answers, and connects as soon as the page is shown', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    render(<WebSocketProvider><ToastProvider><SystemRestartOverlay /><Notices /></ToastProvider></WebSocketProvider>);
    act(() => FakeSocket.last().open());
    act(() => FakeSocket.last().drop());
    await wait(9_000);
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    // Refuse every try for a minute.
    for (let s = 0; s < 56; s++) {
      if (FakeSocket.last().readyState !== FakeSocket.CLOSED) act(() => FakeSocket.last().drop());
      await wait(1_000);
    }
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['warning: The Dojo cannot be reached. This page reconnects by itself.']);
    if (FakeSocket.last().readyState !== FakeSocket.CLOSED) act(() => FakeSocket.last().drop());
    const tries = FakeSocket.instances.length;
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(FakeSocket.instances).toHaveLength(tries + 1);
    act(() => FakeSocket.last().open());
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(FakeSocket.instances, 'an open socket is left alone').toHaveLength(tries + 1);
  });
});
