// The switch card: the owner's one control over whether the agent acts on its own,
// what it has brought him on its own, and what the looks cost. Only the network door is replaced.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ getSetting: vi.fn(), setSetting: vi.fn(), getRaised: vi.fn() }));
vi.mock('../../../lib/api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), ...api }));

import { LooksSettings } from '../LooksSettings';

const quiet = { on: false, raised: [], looks: { count: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 } };

beforeEach(() => {
  api.getSetting.mockReset();
  api.setSetting.mockReset();
  api.getRaised.mockReset();
  api.setSetting.mockResolvedValue({ ok: true, data: { key: 'initiative', value: 'on' } });
});

describe('the switch card', () => {
  it('says what turning it on changes, and with nothing set and nothing raised shows the quiet defaults', async () => {
    api.getSetting.mockResolvedValue({ ok: true, data: { key: 'initiative', value: null } });
    api.getRaised.mockResolvedValue({ ok: true, data: quiet });
    render(<LooksSettings />);
    await waitFor(() => expect(screen.getByText('Your agent acts on its own')).toBeTruthy());
    expect(screen.getByText(/it still texts or calls you when someone else's conversation needs you/)).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'On' }) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText('Nothing yet.')).toBeTruthy();
    expect(screen.getByText('Last 7 days: 0 looks and follow-ups, 0 tokens read, $0.00.')).toBeTruthy();
  });

  it('ticking the checkbox saves initiative on', async () => {
    api.getSetting.mockResolvedValue({ ok: true, data: { key: 'initiative', value: null } });
    api.getRaised.mockResolvedValue({ ok: true, data: quiet });
    render(<LooksSettings />);
    const box = await screen.findByRole('checkbox', { name: 'On' });
    await waitFor(() => expect((box as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(box);
    await waitFor(() => expect(api.setSetting).toHaveBeenCalledWith('initiative', 'on'));
  });

  it('with the switch already on, clearing it saves the empty string', async () => {
    api.getSetting.mockResolvedValue({ ok: true, data: { key: 'initiative', value: 'on' } });
    api.getRaised.mockResolvedValue({ ok: true, data: { ...quiet, on: true } });
    render(<LooksSettings />);
    const box = await screen.findByRole('checkbox', { name: 'On' });
    await waitFor(() => expect((box as HTMLInputElement).disabled).toBe(false));
    expect((box as HTMLInputElement).checked).toBe(true);
    fireEvent.click(box);
    await waitFor(() => expect(api.setSetting).toHaveBeenCalledWith('initiative', ''));
  });

  it('lists what the agent brought, with the reason, the not-sent note and the owner reply', async () => {
    api.getSetting.mockResolvedValue({ ok: true, data: { key: 'initiative', value: 'on' } });
    api.getRaised.mockResolvedValue({
      ok: true,
      data: {
        on: true,
        raised: [{ atMs: 1, channel: 'imessage', topic: 'Shoot moved up', why: 'costly and due today', sent: false, tool: null, reply: 'keep the 20th' }],
        looks: { count: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 },
      },
    });
    render(<LooksSettings />);
    await waitFor(() => expect(screen.getByText('Shoot moved up')).toBeTruthy());
    expect(screen.getByText('Why: costly and due today')).toBeTruthy();
    expect(screen.getByText('Recorded, not sent.')).toBeTruthy();
    expect(screen.getByText('You wrote: "keep the 20th"')).toBeTruthy();
  });

  it('reads a million-scale token count in the cost line', async () => {
    api.getSetting.mockResolvedValue({ ok: true, data: { key: 'initiative', value: 'on' } });
    api.getRaised.mockResolvedValue({
      ok: true,
      data: { on: true, raised: [], looks: { count: 98, inputTokens: 7_400_000, outputTokens: 1, costUsd: 1.12 } },
    });
    render(<LooksSettings />);
    await waitFor(() => expect(screen.getByText('Last 7 days: 98 looks and follow-ups, 7.4 million tokens read, $1.12.')).toBeTruthy());
  });

  it('a failed load leaves the switch usable and says so in place of the list and the cost line', async () => {
    api.getSetting.mockResolvedValue({ ok: true, data: { key: 'initiative', value: null } });
    api.getRaised.mockResolvedValue({ ok: false, error: 'x' });
    render(<LooksSettings />);
    await waitFor(() => expect(screen.getByText('Could not load this right now.')).toBeTruthy());
    expect((screen.getByRole('checkbox', { name: 'On' }) as HTMLInputElement).disabled).toBe(false);
  });
});