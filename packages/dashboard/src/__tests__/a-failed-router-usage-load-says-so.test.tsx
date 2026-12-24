// Router usage that could not be read says so: not "no agent uses Auto", and not another period's numbers.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', () => ({ getRouterStats: vi.fn() }));

import * as api from '../lib/api';
import { RouterUsage } from '../components/RouterUsage';

const stats = { ok: true, data: { totalDecisions: 7, fallbackRate: 0, byTier: [{ tierId: 'light', count: 7 }], byMethod: [], autoRouterEnabled: true } };

describe('router usage when the read fails', () => {
  it('a failed period switch drops the old numbers and offers Retry', async () => {
    vi.mocked(api.getRouterStats).mockResolvedValueOnce(stats as never).mockResolvedValueOnce({ ok: false, error: 'box down' } as never);
    render(<RouterUsage />);
    await screen.findByText('7 picks');
    fireEvent.click(screen.getByText('24H'));
    await screen.findByText(/Could not load tier usage: box down/);
    expect(screen.queryByText('7 picks')).toBeNull();
    expect(screen.queryByText(/No agent uses Auto/)).toBeNull();
    vi.mocked(api.getRouterStats).mockResolvedValue(stats as never);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('7 picks');
  });
});
