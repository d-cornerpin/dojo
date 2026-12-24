// A provider balance is coloured by the owner's own warning threshold: red at or under it, good above.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const request = vi.hoisted(() => vi.fn(async (path: string) => {
  if (path === '/config/openrouter/credits') return { ok: true, data: { balance: 20 } };
  if (path === '/config/deepseek/balance') return { ok: true, data: { balance: 5 } };
  return { ok: true, data: { value: '5' } };
}));
vi.mock('../lib/api', async () => ({ ...(await vi.importActual<Record<string, unknown>>('../lib/api')), request }));

import { OpenRouterBudget, DeepSeekBudget } from '../pages/Costs';

describe('the colour of a provider balance', () => {
  it('is good above the threshold', async () => {
    render(<OpenRouterBudget />);
    await waitFor(() => expect(screen.getByText('$20.00').className).toContain('text-good-ink'));
  });

  it('is red at the threshold', async () => {
    render(<DeepSeekBudget />);
    await waitFor(() => expect(screen.getByText('$5.00').className).toContain('text-error-ink'));
  });

  it('is neither for a balance that is not in dollars, and says why', async () => {
    request.mockImplementation(async (path: string) => (path === '/config/deepseek/balance'
      ? { ok: true, data: { currency: 'CNY', balance: 1 } }
      : { ok: true, data: { value: '5' } }));
    render(<DeepSeekBudget />);
    const figure = await screen.findByText('CN¥1.00');
    expect(figure.className).not.toMatch(/text-(error|good)-ink/);
    expect(screen.getByText(/the threshold counts US dollars only/)).toBeTruthy();
  });
});
