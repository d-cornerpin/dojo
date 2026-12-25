import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { Costs } from '../pages/Costs';

const summary = (totalSpend: number) => ({ ok: true, data: { totalSpend, dailyAvg: 3, byModel: [], byAgent: [], byTier: [] } }) as never;

beforeEach(() => {
  resetFrames();
  vi.mocked(api).getBudgets.mockResolvedValue({ ok: true, data: { global: null, agents: [] } } as never);
  vi.mocked(api).request.mockResolvedValue({ ok: false, error: 'x' } as never);
  vi.mocked(api).getPricingSyncStatus.mockResolvedValue({ ok: false, error: 'x' } as never);
});
afterEach(() => { vi.clearAllMocks(); });

const busy = () => screen.getByText('Total Spend').closest('.ledger')!.getAttribute('aria-busy');

describe('choosing another period in the Ledger', () => {
  it('marks the figures busy until the figures of that period have arrived', async () => {
    vi.mocked(api).getCostSummary.mockResolvedValueOnce(summary(7));
    render(<Costs />);
    await screen.findByText('$7.00');
    expect(busy()).toBe('false');

    let answer: (v: never) => void = () => {};
    vi.mocked(api).getCostSummary.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    fireEvent.click(screen.getByRole('tab', { name: '7D' }));
    expect(busy()).toBe('true');
    expect(screen.getByText('$7.00')).toBeTruthy();

    answer(summary(9));
    await screen.findByText('$9.00');
    await waitFor(() => expect(busy()).toBe('false'));
  });
});
