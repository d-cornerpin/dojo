// The switch card shows the switch from the one answer that also carries the cost line.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ getSetting: vi.fn(), setSetting: vi.fn(), getRaised: vi.fn() }));
vi.mock('../../../lib/api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), ...api }));

import { LooksSettings } from '../LooksSettings';

const answer = (on: boolean) => ({ ok: true, data: { on, looks: { count: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 } } });

beforeEach(() => {
  api.getSetting.mockReset().mockResolvedValue({ ok: false, error: 'x' });
  api.getRaised.mockReset();
});

describe('the switch card reads the switch', () => {
  it('ticked when the one answer says on, even if a separate settings read would fail', async () => {
    api.getRaised.mockResolvedValue(answer(true));
    render(<LooksSettings />);
    await waitFor(() => expect(screen.getByText(/Last 7 days: 0 looks and follow-ups/)).toBeTruthy());
    expect((screen.getByRole('checkbox', { name: 'On' }) as HTMLInputElement).checked).toBe(true);
    expect(api.getSetting).not.toHaveBeenCalled();
  });

  it('not ticked when the one answer says off', async () => {
    api.getRaised.mockResolvedValue(answer(false));
    render(<LooksSettings />);
    await waitFor(() => expect(screen.getByText(/Last 7 days: 0 looks and follow-ups/)).toBeTruthy());
    expect((screen.getByRole('checkbox', { name: 'On' }) as HTMLInputElement).checked).toBe(false);
  });
});
