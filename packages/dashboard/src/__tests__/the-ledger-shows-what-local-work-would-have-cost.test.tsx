// The Ledger's "Local work" tile prices the period's free-model tokens at the most-used paid
// model's rate. It is a figure to look at only: never part of the total, and gone when the
// summary has no local work to price (null or missing).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { resetFrames } from './helpers/frames';

// The permissive factory the smoke floor uses — every exported FUNCTION answers
// `{ ok: true, data: [] }`, every exported constant stays real — so the page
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
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { Costs } from '../pages/Costs';

const mocked = () => vi.mocked(api);

beforeEach(() => {
  resetFrames();
  // The door this file is about: a summary with no local work priced, and the
  // ones the page reads alongside it.
  mocked().getCostSummary.mockResolvedValue({
    ok: true,
    data: { totalSpend: 99, dailyAvg: 3, byModel: [], byAgent: [], byTier: [] },
  } as never);
  mocked().getAgents.mockResolvedValue({ ok: true, data: [] } as never);
  mocked().getPricingSyncStatus.mockResolvedValue({ ok: false, error: 'x' } as never);
  mocked().request.mockResolvedValue({ ok: false, error: 'x' } as never);
});
afterEach(() => { vi.clearAllMocks(); });

const renderCosts = async () => {
  const view = render(<Costs />);
  await screen.findByText('Ledger');
  return view;
};

describe('the ledger shows what local work would have cost', () => {
  it('shows the local figure at the most-used paid model’s rate', async () => {
    mocked().getCostSummary.mockResolvedValue({
      ok: true,
      data: {
        totalSpend: 99, dailyAvg: 3, byModel: [], byAgent: [], byTier: [],
        localWork: { usd: 4.1, priceModelName: 'Big Cloud' },
      },
    } as never);
    await renderCosts();

    const tile = screen.getByText('Local work').parentElement as HTMLElement;
    expect(tile.textContent).toContain('$4.10');
    expect(tile.textContent).toContain("at Big Cloud's rate");
  });

  it('renders no tile when localWork is null or missing', async () => {
    mocked().getCostSummary.mockResolvedValue({
      ok: true,
      data: { totalSpend: 99, dailyAvg: 3, byModel: [], byAgent: [], byTier: [], localWork: null },
    } as never);
    const first = await renderCosts();
    expect(screen.queryByText('Local work')).toBeNull();

    first.unmount();
    // A summary with no localWork field at all — an older server.
    mocked().getCostSummary.mockResolvedValue({
      ok: true,
      data: { totalSpend: 99, dailyAvg: 3, byModel: [], byAgent: [], byTier: [] },
    } as never);
    await renderCosts();
    expect(screen.queryByText('Local work')).toBeNull();
  });

  it('keeps the local figure out of the total spend tile', async () => {
    mocked().getCostSummary.mockResolvedValue({
      ok: true,
      data: {
        totalSpend: 99, dailyAvg: 3, byModel: [], byAgent: [], byTier: [],
        localWork: { usd: 4.1, priceModelName: 'Big Cloud' },
      },
    } as never);
    await renderCosts();

    const tile = screen.getByText('Total Spend').parentElement as HTMLElement;
    expect(tile.textContent, 'the summary’s own totalSpend').toContain('$99.00');
    expect(tile.textContent, 'the local figure is not added to it').not.toContain('$103.10');
  });
});
