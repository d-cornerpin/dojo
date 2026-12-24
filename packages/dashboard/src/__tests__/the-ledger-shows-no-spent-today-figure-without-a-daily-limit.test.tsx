// The server counts the last 24 hours' spend only against a daily limit; with none, the Ledger shows no figure, never $0.00.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const ok = (data: unknown) => ({ ok: true, data });
const getBudgets = vi.hoisted(() => vi.fn(async () => ({ ok: true, data: { global: null as { limitUsd: number; spentUsd: number } | null, agents: [] } })));
vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  getCostSummary: vi.fn(async () => ok({ totalSpend: 12, dailyAvg: 12, byModel: [], byAgent: [], byTier: [] })),
  getBudgets,
  getAgents: vi.fn(async () => ok([])),
  getPricingSyncStatus: vi.fn(async () => ({ ok: false, error: 'x' })),
  request: vi.fn(async () => ({ ok: false, error: 'x' })),
}));
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ subscribe: () => () => {} }) }));

import { Costs } from '../pages/Costs';

describe('the Ledger with no daily limit', () => {
  it('offers the limit field and says nothing about what was spent', async () => {
    render(<Costs />);
    expect((await screen.findByLabelText('Daily budget')).getAttribute('placeholder')).toBe('No limit');
    expect(screen.queryByText('Spent, last 24 hours')).toBeNull();
    expect(screen.queryByText('$0.00')).toBeNull();
  });

  it('with a limit, names the figure for the last 24 hours', async () => {
    getBudgets.mockResolvedValueOnce({ ok: true, data: { global: { limitUsd: 5, spentUsd: 2 }, agents: [] } });
    render(<Costs />);
    expect(await screen.findByText('Spent, last 24 hours')).toBeTruthy();
    expect(screen.getByText('$2.00 / $5.00')).toBeTruthy();
  });
});
