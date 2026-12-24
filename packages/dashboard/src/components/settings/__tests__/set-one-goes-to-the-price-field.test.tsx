// "Set one" under an unpriced model puts the cursor in its price field, with the row shut or already open.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { Model } from '@dojo/shared';

vi.mock('../../../hooks/useToast', () => ({
  useToast: () => ({ success: () => {}, error: () => {} }),
  ToastProvider: ({ children }: { children: ReactElement }) => children,
}));

import { ModelRow } from '../ModelRows';

const model = {
  id: 'm1', providerId: 'p', name: 'Some Model', apiModelId: 'some-model', capabilities: ['chat'], contextWindow: 131_072,
  inputCostPerM: null, outputCostPerM: null, pricingUnit: 'token', priceUnknown: true, isEnabled: true,
} as unknown as Model;

describe('"Set one"', () => {
  for (const opened of [false, true]) {
    it(`focuses the price field when the row is ${opened ? 'already open' : 'shut'}`, () => {
      render(<ModelRow model={model} providerType="openai-compatible" isPrimaryModel={false} onToggle={() => {}} onPricingChange={() => {}} />);
      if (opened) fireEvent.click(screen.getByRole('button', { name: 'Some Model' }));
      fireEvent.click(screen.getByRole('button', { name: 'Set one' }));
      expect(document.activeElement).toBe(screen.getByLabelText('Input $/M', { selector: 'input' }));
    });
  }
});
