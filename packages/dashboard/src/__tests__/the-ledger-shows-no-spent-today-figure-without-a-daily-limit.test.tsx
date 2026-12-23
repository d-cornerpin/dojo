// The server counts today's spend only against a daily limit; with none, the Ledger shows no figure, never $0.00.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const ok = (data: unknown) => ({ ok: true, data });
vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  getCostSummary: vi.fn(async () => ok({ totalSpend: 12, dailyAvg: 12, byModel: [], byAgent: [], byTier: [] })),
  getBudgets: vi.fn(async () => ok({ global: null, agents: [] })),
  getAgents: vi.fn(async () => ok([])),
  getPricingSyncStatus: vi.fn(async () => ({ ok: false, error: 'x' })),
  request: vi.fn(async () => ({ ok: false, error: 'x' })),
}));
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ subscribe: () => () => {} }) }));

import { Costs } from '../pages/Costs';

describe('the Ledger with no daily limit', () => {
  it('offers the limit field and says nothing about what was spent today', async () => {
    render(<Costs />);
    expect((await screen.findByLabelText('Daily budget')).getAttribute('placeholder')).toBe('No limit');
    expect(screen.queryByText('Spent today')).toBeNull();
    expect(screen.queryByText('$0.00')).toBeNull();
  });
});
