// A refused save of the switch is said on the card, and the words go when a later save works.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ getSetting: vi.fn(), setSetting: vi.fn(), getRaised: vi.fn() }));
vi.mock('../../../lib/api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), ...api }));

import { LooksSettings } from '../LooksSettings';

beforeEach(() => {
  api.setSetting.mockReset();
  api.getRaised.mockReset().mockResolvedValue({ ok: true, data: { on: false, looks: { count: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 } } });
});

describe('the switch card', () => {
  it('says the server words when a save is refused and drops them after a good save', async () => {
    api.setSetting.mockResolvedValueOnce({ ok: false, error: 'The Dojo could not be reached.' });
    render(<LooksSettings />);
    const box = await screen.findByRole('switch', { name: 'Acts on its own' });
    await waitFor(() => expect((box as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(box);
    expect((await screen.findByRole('alert')).textContent).toBe('The Dojo could not be reached.');
    api.setSetting.mockResolvedValueOnce({ ok: true, data: { key: 'initiative', value: 'on' } });
    fireEvent.click(box);
    await waitFor(() => expect(screen.queryByText('The Dojo could not be reached.')).toBeNull());
  });
});
