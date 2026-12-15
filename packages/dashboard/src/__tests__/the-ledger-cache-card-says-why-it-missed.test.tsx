// The Ledger's cache-share card: the period's cache share as one percentage,
// the miss counts by cause under it, and no card when the server has nothing
// to show. The setup follows `the-budget-tile-uses-the-servers-numbers.test.tsx`:
// permissive api factory, fake frame bus, the real page.

import type { ReactElement } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { resetFrames } from './helpers/frames';

// The permissive factory the budget-tile test uses: every exported FUNCTION answers
// `{ ok: true, data: [] }`, every exported constant stays real, so the page mounts
// on its own terms and the summary's `cacheShare` is this file's only override.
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
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { Costs } from '../pages/Costs';

const mocked = () => vi.mocked(api);

// The card reads only `cacheShare`, so every case varies just that one field.
const summaryWithCache = (cacheShare: unknown) => ({
  ok: true,
  data: { totalSpend: 99, dailyAvg: 3, byModel: [], byAgent: [], byTier: [], cacheShare },
} as never);

beforeEach(() => {
  resetFrames();
  mocked().getCostSummary.mockResolvedValue(summaryWithCache(null));
  mocked().getAgents.mockResolvedValue({ ok: true, data: [] } as never);
  mocked().getPricingSyncStatus.mockResolvedValue({ ok: false, error: 'x' } as never);
  mocked().request.mockResolvedValue({ ok: false, error: 'x' } as never);
});
afterEach(() => { vi.clearAllMocks(); });

const renderCosts = async () => {
  render(<Costs />);
  await screen.findByText('Ledger');
};

describe('the ledger cache card says why it missed', () => {
  it('shows the share and the miss causes with their counts', async () => {
    mocked().getCostSummary.mockResolvedValue(summaryWithCache({
      share: 0.82, misses: { pause: 14, model: 2, other: 3 },
    }));
    await renderCosts();

    expect(screen.getByText('Cache share')).toBeTruthy();
    expect(screen.getByText('82%')).toBeTruthy();
    expect(screen.getByText(/pause of more than 5 minutes/).textContent).toContain('14 times');
  });

  it('shows only the percentage when every miss count is zero', async () => {
    mocked().getCostSummary.mockResolvedValue(summaryWithCache({
      share: 0.5, misses: { pause: 0, model: 0, other: 0 },
    }));
    await renderCosts();

    expect(screen.getByText('Cache share')).toBeTruthy();
    expect(screen.getByText('50%')).toBeTruthy();
    expect(screen.queryByText(/times\./)).toBeNull();
  });

  it('shows no card when the server sends a null cache share', async () => {
    mocked().getCostSummary.mockResolvedValue(summaryWithCache(null));
    await renderCosts();
    expect(screen.queryByText('Cache share')).toBeNull();
  });

  it('shows no card when the server sends no cacheShare field at all', async () => {
    mocked().getCostSummary.mockResolvedValue({
      ok: true,
      data: { totalSpend: 99, dailyAvg: 3, byModel: [], byAgent: [], byTier: [] },
    } as never);
    await renderCosts();
    expect(screen.queryByText('Cache share')).toBeNull();
  });
});
