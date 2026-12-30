// An answer still on its way from an earlier sign-in wait leaves the newer wait on a Google or Microsoft card alone.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const net = vi.hoisted(() => ({ asked: 0, hold: false, release: [] as Array<() => void> }));

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const account = (id: string, position: number, lastVerified: string | null) => ({ id, kind: 'agent', position, email: `${id}@example.test`, connected: false, services: {}, watchEmail: false, sendEmail: false, lastVerified });
  const status = (first: ReturnType<typeof account>) => ({ slots: { agent: {}, user: {} }, accounts: [first, account('second', 2, null)], maxPerKind: 5, lastActivity: null, todayActivity: { reads: 0, writes: 0 } });
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    request: vi.fn(async (path: string) => {
      if (!path.endsWith('/status')) return { ok: true, data: { authUrl: 'https://sign-in.example.test' } };
      net.asked += 1;
      if (!net.hold) return { ok: true, data: status(account('first', 1, null)) };
      // The first account comes back signed in, once the test lets the answer arrive.
      await new Promise<void>(resolve => net.release.push(resolve));
      return { ok: true, data: status({ ...account('first', 1, '2026-01-02'), connected: true }) };
    }),
  });
});

import * as api from '../lib/api';
import { GoogleWorkspaceSettings } from '../components/GoogleWorkspaceSettings';
import { MicrosoftWorkspaceSettings } from '../components/MicrosoftWorkspaceSettings';

afterEach(() => { vi.useRealTimers(); Object.assign(net, { asked: 0, hold: false, release: [] }); });

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** What the latest question will answer, and the page drawn once it has. */
const latest = () => vi.mocked(api.request).mock.results.at(-1)!.value as Promise<unknown>;
const answered = () => act(async () => { await latest(); });
const reconnect = () => screen.getAllByRole('button', { name: /^Reconnect / }) as HTMLButtonElement[];

describe.each([['google', GoogleWorkspaceSettings], ['microsoft', MicrosoftWorkspaceSettings]] as const)('the %s card', (_provider, Card) => {
  it('asks once at a time, and an older wait\'s answer does not end the newer one', async () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'open').mockReturnValue(null);
    render(<Card />);
    await answered();
    net.hold = true;

    fireEvent.click(reconnect()[0]);
    await answered();   // the sign-in address
    await pass(9000);
    expect(net.asked).toBe(2); // the load, and one question still unanswered

    const held = latest();
    fireEvent.click(reconnect()[1]);
    await answered();
    expect(reconnect()[1].disabled).toBe(true);
    await act(async () => { net.release[0](); await held; });

    expect(reconnect()).toHaveLength(2);
    expect(reconnect()[1].disabled).toBe(true);
  });
});
