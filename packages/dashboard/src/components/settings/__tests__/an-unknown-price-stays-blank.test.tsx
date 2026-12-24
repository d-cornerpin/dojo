// An unknown price shows as blank boxes; a typed 0 is saved as free, and a box left blank stays unknown.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { Model } from '@dojo/shared';

vi.mock('../../../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../../../lib/api')),
  updateModelPricing: vi.fn(async () => ({ ok: true, data: {} })),
}));
vi.mock('../../../hooks/useToast', () => ({
  useToast: () => ({ success: () => {}, error: () => {} }),
  ToastProvider: ({ children }: { children: ReactElement }) => children,
}));

import * as api from '../../../lib/api';
import { ModelRow } from '../ModelRows';

const model = {
  id: 'm1', providerId: 'p', name: 'Some Model', apiModelId: 'some-model', capabilities: ['chat'], contextWindow: 131_072,
  inputCostPerM: null, outputCostPerM: null, pricingUnit: 'token', priceUnknown: true, isEnabled: true,
} as unknown as Model;

const openInput = () => {
  render(<ModelRow model={model} providerType="openai-compatible" isPrimaryModel={false} onToggle={() => {}} onPricingChange={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Some Model' }));
  const input = screen.getByLabelText('Input $/M', { selector: 'input' }) as HTMLInputElement;
  expect(input.value).toBe('');
  return input;
};

beforeEach(() => { vi.mocked(api.updateModelPricing).mockClear(); });

describe('an unknown price', () => {
  it('a typed 0 is saved, and the blank output is not sent', async () => {
    const input = openInput();
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.blur(input);
    await waitFor(() => expect(api.updateModelPricing).toHaveBeenCalledWith('m1', { pricingUnit: 'token', inputCostPerM: 0 }));
  });

  it('leaving a blank box saves nothing', () => {
    fireEvent.blur(openInput());
    expect(api.updateModelPricing).not.toHaveBeenCalled();
  });
});
