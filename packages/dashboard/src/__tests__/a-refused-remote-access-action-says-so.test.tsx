// ── A REFUSED REMOTE-ACCESS ACTION SAYS SO. ───────────────────────────────────
//
// Enable, Disable, Install and Save URL on the Remote Access card threw the server's answer
// away, so a refused one left the card unchanged with no reason. The refusal must be shown, a
// refused token save must stop the enable, and a later success clears the message. Mounted
// through the whole Platform tab (the card is not exported).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';

const answers: Record<string, { ok: boolean; error?: string; data?: unknown }> = {};
const calls: string[] = [];

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    request: vi.fn(async (path: string) => {
      calls.push(path);
      return answers[path] ?? { ok: false, error: 'offline' };
    }),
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

const remote = () => screen.findByRole('switch', { name: 'Remote access' });

const stopped = {
  ok: true,
  data: { enabled: false, mode: 'quick', status: 'stopped', url: null, error: null, startedAt: null, cloudflaredInstalled: true },
};

beforeEach(() => {
  for (const k of Object.keys(answers)) delete answers[k];
  calls.length = 0;
  answers['/system/tunnel'] = stopped;
});

describe('a refused remote-access action', () => {
  it('(a) shows the reason when Enable is refused', async () => {
    answers['/system/tunnel/enable'] = { ok: false, error: 'tunnel refused' };
    render(<PlatformTab />);
    fireEvent.click(await remote());
    expect(await screen.findByText('tunnel refused')).toBeTruthy();
  });

  it('(b) does not enable when the token save is refused, and says why', async () => {
    answers['/system/tunnel/token'] = { ok: false, error: 'token refused' };
    answers['/system/tunnel/enable'] = { ok: true, data: {} };
    render(<PlatformTab />);
    await remote();
    fireEvent.click(screen.getByRole('button', { name: 'Remote access' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Named' }));
    fireEvent.change(screen.getByPlaceholderText(/Cloudflare tunnel token/), { target: { value: 'eyJabc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByText('token refused')).toBeTruthy();
    expect(calls).toContain('/system/tunnel/token');
    expect(calls).not.toContain('/system/tunnel/enable');
  });

  it('(d) shows the switch on while a tunnel that is down waits, keeps the picked kind, and goes on reading', async () => {
    const down = { ...stopped.data, enabled: true, status: 'error', error: 'tunnel exited' };
    answers['/system/tunnel'] = { ok: true, data: down };
    render(<PlatformTab />);
    await screen.findByText('tunnel exited');
    expect((await remote()).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('img', { name: 'Reachable from the internet' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Named' }));
    const read = calls.filter((c) => c === '/system/tunnel').length;
    await waitFor(() => expect(calls.filter((c) => c === '/system/tunnel').length).toBeGreaterThan(read), { timeout: 4000 });
    expect(screen.getByRole('radio', { name: 'Named' }).getAttribute('aria-checked')).toBe('true');
    answers['/system/tunnel'] = { ok: true, data: { ...down, status: 'active', error: null } };
    expect(await screen.findByRole('img', { name: 'Reachable from the internet' }, { timeout: 4000 })).toBeTruthy();
    // The tunnel that came up is the quick one: that is the kind shown, not the pick.
    expect(screen.getByRole('radio', { name: 'Quick' }).getAttribute('aria-checked')).toBe('true');
  }, 12000);

  it('(c) a later successful action clears the message', async () => {
    answers['/system/tunnel/enable'] = { ok: false, error: 'tunnel refused' };
    render(<PlatformTab />);
    fireEvent.click(await remote());
    await screen.findByText('tunnel refused');
    answers['/system/tunnel/enable'] = { ok: true, data: {} };
    fireEvent.click(await remote());
    await waitFor(() => expect(screen.queryByText('tunnel refused')).toBeNull());
  });
});
