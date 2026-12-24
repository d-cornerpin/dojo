// ── THE TUNNEL COPY CONTROL IS A BUTTON, SO KEYBOARD CAN REACH IT. ────────────
//
// `RemoteAccessSettings` drew "Copy" as a `<span className="link" onClick=…>`. A span is not
// focusable and has no key handling, so a keyboard-only owner could not copy the tunnel address
// at all — the mouse was the only way in. The control must be a real `<button>`. Mounted through
// the whole Platform tab (the card is not exported); the tunnel door is the only one that answers,
// and answers ACTIVE with a URL so the Copy control is on screen.

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    // The tunnel door answers ACTIVE with a URL; every other door answers failure, exactly as in
    // the failed-load smoke, so the only thing this tab is showing that matters is the Copy control.
    request: vi.fn(async (path: string) =>
      path === '/system/tunnel'
        ? {
            ok: true,
            data: {
              enabled: true, mode: 'quick', status: 'active',
              url: 'https://dojo-a.trycloudflare.com', error: null,
              startedAt: 1, cloudflaredInstalled: true,
            },
          }
        : { ok: false, error: 'offline' },
    ),
  });
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return {
    useWebSocket: fakeUseWebSocket,
    WebSocketProvider: ({ children }: { children: ReactElement }) => children,
  };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return {
    useToast: () => stub.value,
    ToastProvider: ({ children }: { children: ReactElement }) => children,
  };
});

import { PlatformTab } from '../components/settings/PlatformTab';

describe('the tunnel copy control', () => {
  it('is a real button, so a keyboard-only owner can reach it', async () => {
    render(<PlatformTab />);
    await screen.findByRole('switch', { name: 'Remote access' });
    fireEvent.click(screen.getByRole('button', { name: 'Remote access' }));
    const copy = await screen.findByRole('button', { name: 'Copy' });
    expect(copy).toBeTruthy();
  });
});
