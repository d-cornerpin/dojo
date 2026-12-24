// The switch card: the owner's one control over whether the agent acts on its own, and what the
// looks cost. Only the network door is replaced.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ setSetting: vi.fn(), getRaised: vi.fn() }));
vi.mock('../../../lib/api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), ...api }));

import { LooksSettings } from '../LooksSettings';

const quiet = { on: false, looks: { count: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 } };

beforeEach(() => {
  api.setSetting.mockReset();
  api.getRaised.mockReset();
  api.setSetting.mockResolvedValue({ ok: true, data: { key: 'initiative', value: 'on' } });
});

describe('the switch card', () => {
  it('says what turning it on changes, and shows the quiet defaults', async () => {
    api.getRaised.mockResolvedValue({ ok: true, data: quiet });
    render(<LooksSettings />);
    await screen.findByText('$0.00 this week');
    fireEvent.click(screen.getByRole('button', { name: 'Acts on its own' }));
    expect(screen.getByText(/it still texts or calls you when someone else's conversation needs you/)).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Acts on its own' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Last 7 days: 0 looks and follow-ups, 0 tokens read.')).toBeTruthy();
  });

  it('the switch saves initiative on', async () => {
    api.getRaised.mockResolvedValue({ ok: true, data: quiet });
    render(<LooksSettings />);
    const box = await screen.findByRole('switch', { name: 'Acts on its own' });
    await waitFor(() => expect((box as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(box);
    await waitFor(() => expect(api.setSetting).toHaveBeenCalledWith('initiative', 'on'));
  });

  it('with the switch already on, clearing it saves the empty string', async () => {
    api.getRaised.mockResolvedValue({ ok: true, data: { ...quiet, on: true } });
    render(<LooksSettings />);
    const box = await screen.findByRole('switch', { name: 'Acts on its own' });
    await waitFor(() => expect((box as HTMLButtonElement).disabled).toBe(false));
    expect(box.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(box);
    await waitFor(() => expect(api.setSetting).toHaveBeenCalledWith('initiative', ''));
  });

  it('reads a million-scale token count in the cost line', async () => {
    api.getRaised.mockResolvedValue({
      ok: true,
      data: { on: true, looks: { count: 98, inputTokens: 7_400_000, outputTokens: 1, costUsd: 1.12 } },
    });
    render(<LooksSettings />);
    expect(await screen.findByText('$1.12 this week')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Acts on its own' }));
    expect(screen.getByText('Last 7 days: 98 looks and follow-ups, 7.4 million tokens read.')).toBeTruthy();
  });

  it('a failed load says so and does not offer the switch it could not read', async () => {
    api.getRaised.mockResolvedValue({ ok: false, error: 'x' });
    render(<LooksSettings />);
    await waitFor(() => expect(screen.getByText(/Could not load this right now/)).toBeTruthy());
    expect((screen.getByRole('switch', { name: 'Acts on its own' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a failed re-read after a good one keeps the switch usable and as it was', async () => {
    api.getRaised.mockResolvedValueOnce({ ok: true, data: { ...quiet, on: true } }).mockResolvedValue({ ok: false, error: 'x' });
    render(<LooksSettings />);
    const box = (await screen.findByRole('switch', { name: 'Acts on its own' })) as HTMLButtonElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    fireEvent.click(box);
    await waitFor(() => expect(screen.getByText(/Could not load this right now/)).toBeTruthy());
    expect(box.disabled).toBe(false);
    expect(box.getAttribute('aria-checked')).toBe('true');
  });
});
