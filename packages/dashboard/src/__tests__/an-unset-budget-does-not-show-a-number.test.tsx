// An empty budget field says "No limit", never a bare number that reads as a limit that is set.
import type { ReactElement } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

// The shared api stub: functions answer `{ ok: true, data: [] }`, constants stay real; the summary's `cacheShare` is this file's only override.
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

const mocked = () => vi.mocked(api);

describe('an unset budget', () => {
  it('shows "No limit" in the budget field and marks the threshold hint as an example', async () => {
    mocked().getCostSummary.mockResolvedValue({ ok: true, data: { totalSpend: 0, dailyAvg: 0, byModel: [], byAgent: [], byTier: [] } } as never);
    mocked().getBudgets.mockResolvedValue({ ok: true, data: { global: null, agents: [], globalSpentToday: 0 } } as never);
    mocked().getPricingSyncStatus.mockResolvedValue({ ok: false, error: 'x' } as never);
    mocked().request.mockImplementation((async (path: string) => ({ ok: true, data: path.endsWith('/threshold') ? {} : { total_credits: 1, total_usage: 0 } })) as never);
    render(<Costs />);

    expect((await screen.findByLabelText('Daily budget')).getAttribute('placeholder')).toBe('No limit');
    fireEvent.click(await screen.findByRole('button', { name: 'OpenRouter balance' }));
    const thresholds = await screen.findAllByLabelText('Warning threshold');
    expect(thresholds[0].getAttribute('placeholder')).toBe('e.g. 10');
  });
});
