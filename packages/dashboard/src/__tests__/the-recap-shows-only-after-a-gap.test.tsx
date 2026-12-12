// The recap shows only after a gap: a first visit on a device says nothing, and the server's
// words appear only when a stored last-seen time exists and the answer carries words. The stored
// time is refreshed on mount and whenever the tab goes hidden, so the next visit measures a gap.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const addActionToast = vi.hoisted(() => vi.fn());

// The permissive factory the smoke floor uses: every exported FUNCTION answers
// `{ ok: true, data: [] }`, every exported constant stays real, so the piece
// mounts on its own terms and the doors this file is about are the only overrides.
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function'
      ? vi.fn(async () => ({ ok: true, data: [] }))
      : actual[key];
  }
  stub.getToken = vi.fn(() => null);
  stub.clearToken = vi.fn(() => undefined);
  return stub;
});
vi.mock('../hooks/useToast', () => ({
  useToast: () => ({ addActionToast }),
  ToastProvider: ({ children }: { children: ReactNode }) => children,
}));

import * as api from '../lib/api';
import { ReturnRecap } from '../components/ReturnRecap';

const mocked = () => vi.mocked(api);

const WORDS = 'While you were away, the Healer ran and two agents finished their work.';

beforeEach(() => {
  localStorage.clear();
  addActionToast.mockClear();
  mocked().getRecap.mockResolvedValue({ ok: true, data: { words: null } } as never);
});
afterEach(() => { vi.clearAllMocks(); });

/** Flush the mount effect's promises so an absent call stays absent. */
const flush = async () => { await act(async () => { await Promise.resolve(); }); };

describe('the recap shows only after a gap', () => {
  it('a stored last-seen time and the server words raise one quiet toast', async () => {
    const since = Date.now() - 3_600_000;
    localStorage.setItem('dojo_last_seen_at', String(since));
    mocked().getRecap.mockResolvedValue({ ok: true, data: { words: WORDS } } as never);

    render(<ReturnRecap />);
    await waitFor(() => expect(addActionToast).toHaveBeenCalledTimes(1));

    expect(mocked().getRecap).toHaveBeenCalledWith(since);
    expect(addActionToast).toHaveBeenCalledWith(expect.objectContaining({
      message: WORDS,
      dedupeKey: 'recap',
      level: 'info',
      needsAction: false,
    }));
  });

  it('a first visit on a device calls nothing and shows nothing', async () => {
    render(<ReturnRecap />);
    await flush();

    expect(mocked().getRecap).not.toHaveBeenCalled();
    expect(addActionToast).not.toHaveBeenCalled();
  });

  it('an answer with no words, or a failed answer, raises no toast', async () => {
    localStorage.setItem('dojo_last_seen_at', String(Date.now() - 60_000));

    mocked().getRecap.mockResolvedValue({ ok: true, data: { words: null } } as never);
    render(<ReturnRecap />);
    await waitFor(() => expect(mocked().getRecap).toHaveBeenCalledTimes(1));
    await flush();
    expect(addActionToast).not.toHaveBeenCalled();

    mocked().getRecap.mockResolvedValue({ ok: false, error: 'x' } as never);
    render(<ReturnRecap />);
    await waitFor(() => expect(mocked().getRecap).toHaveBeenCalledTimes(2));
    await flush();
    expect(addActionToast).not.toHaveBeenCalled();
  });

  it('the stored time is recent after mount and written again when the tab hides', async () => {
    render(<ReturnRecap />);
    await waitFor(() => expect(localStorage.getItem('dojo_last_seen_at')).not.toBeNull());
    const stamped = localStorage.getItem('dojo_last_seen_at');
    expect(Number(stamped)).toBeGreaterThan(0);
    expect(Math.abs(Number(stamped) - Date.now())).toBeLessThan(10_000);

    localStorage.setItem('dojo_last_seen_at', '123');
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(localStorage.getItem('dojo_last_seen_at')).not.toEqual('123');
    expect(Number(localStorage.getItem('dojo_last_seen_at'))).toBeGreaterThan(123);
  });

  it('a throwing localStorage does not throw out of the component', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    expect(() => render(<ReturnRecap />)).not.toThrow();
    spy.mockRestore();
  });
});
