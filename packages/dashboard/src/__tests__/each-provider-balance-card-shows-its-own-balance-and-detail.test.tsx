// The OpenRouter and DeepSeek rows on the Costs page each show their balance, their one detail line and their top-up link.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const request = vi.hoisted(() => vi.fn(async (path: string) => {
  if (path === '/config/openrouter/credits') return { ok: true, data: { total_credits: 50, total_usage: 12.345, balance: 37.655 } };
  if (path === '/config/deepseek/balance') return { ok: true, data: { currency: 'USD', balance: 120, granted_balance: 2, topped_up_balance: 118, is_available: true } };
  return { ok: true, data: { value: '10' } };
}));
vi.mock('../lib/api', async () => ({ ...(await vi.importActual<Record<string, unknown>>('../lib/api')), request }));

import { OpenRouterBudget, DeepSeekBudget } from '../pages/Costs';
import { byTip } from './helpers/by-tip';

describe('each provider balance card', () => {
  it('OpenRouter: balance, lifetime spend and its credits link', async () => {
    render(<OpenRouterBudget />);
    expect(await screen.findByText('OpenRouter balance')).toBeTruthy();
    expect(screen.getByText('$37.66')).toBeTruthy();
    expect(screen.getByText('Lifetime spend $12.35')).toBeTruthy();
    expect(byTip('Open OpenRouter credits page in a new tab').getAttribute('href')).toBe('https://openrouter.ai/settings/credits');
  });

  it('DeepSeek: balance, topped up with granted, and its top-up link', async () => {
    render(<DeepSeekBudget />);
    expect(await screen.findByText('DeepSeek balance')).toBeTruthy();
    expect(screen.getByText('$120.00')).toBeTruthy();
    expect(screen.getByText('Topped up $118.00 · Granted $2.00')).toBeTruthy();
    expect(byTip('Open DeepSeek top-up page in a new tab').getAttribute('href')).toBe('https://platform.deepseek.com/top_up');
  });

  it('DeepSeek held in another currency: every figure in it', async () => {
    request.mockImplementation(async (path: string) => (path === '/config/deepseek/balance'
      ? { ok: true, data: { currency: 'CNY', balance: 100, granted_balance: 2, topped_up_balance: 98, is_available: true } }
      : { ok: true, data: { value: '10' } }));
    render(<DeepSeekBudget />);
    expect(await screen.findByText('CN¥100.00')).toBeTruthy();
    expect(screen.getByText(/^Topped up CN¥98\.00 · Granted CN¥2\.00/)).toBeTruthy();
  });
});
