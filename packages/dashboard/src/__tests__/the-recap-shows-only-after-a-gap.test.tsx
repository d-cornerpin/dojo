// The visit message: opening the dashboard asks once, and the server's words are raised as one quiet toast.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const addActionToast = vi.hoisted(() => vi.fn());

// The permissive factory the smoke floor uses: every exported FUNCTION answers
// `{ ok: true, data: [] }`, every exported constant stays real, so the piece
// mounts on its own terms and the doors this file is about are the only overrides.
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useToast', () => ({
  useToast: () => ({ addActionToast }),
  ToastProvider: ({ children }: { children: ReactNode }) => children,
}));

import * as api from '../lib/api';
import { ReturnRecap } from '../components/ReturnRecap';

const mocked = () => vi.mocked(api);

const WORDS = '1 card is waiting for you.';

beforeEach(() => {
  localStorage.clear();
  addActionToast.mockClear();
});
afterEach(() => { vi.clearAllMocks(); });

/** Flush the mount effect's promises so an absent call stays absent. */
const flush = async () => { await act(async () => { await Promise.resolve(); }); };

describe('the visit message', () => {
  it('opening the dashboard raises the server words as one quiet toast, on a first visit too', async () => {
    mocked().getRecap.mockResolvedValue({ ok: true, data: { words: WORDS } } as never);

    render(<ReturnRecap />);
    await waitFor(() => expect(addActionToast).toHaveBeenCalledTimes(1));

    expect(addActionToast).toHaveBeenCalledWith(expect.objectContaining({
      message: WORDS,
      dedupeKey: 'recap',
      level: 'info',
      needsAction: false,
    }));
  });

  it('an answer with no words, or a failed answer, raises no toast', async () => {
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
});
