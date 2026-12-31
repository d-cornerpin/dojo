// The Dojo's own two models are refused a switch-off and a delete, so their rows offer neither.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { Model } from '@dojo/shared';

vi.mock('../../../hooks/useToast', () => ({
  useToast: () => ({ success: () => {}, error: () => {} }),
  ToastProvider: ({ children }: { children: ReactElement }) => children,
}));

import { ModelRow } from '../ModelRows';

const open = (own: boolean) => {
  const { unmount } = render(
    <ModelRow
      model={{
        id: 'm1', providerId: 'p', name: 'Some Model', apiModelId: 'some-model', capabilities: ['tools'], contextWindow: 131_072,
        inputCostPerM: 0, outputCostPerM: 0, pricingUnit: 'token', isEnabled: true, protected: own, numCtxOverride: null, numCtxRecommended: null,
      } as unknown as Model}
      providerType="ollama" isPrimaryModel={false} onToggle={() => {}} onPricingChange={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Some Model' }));
  return unmount;
};
const offered = () => [screen.queryByRole('switch', { name: 'Use Some Model' }), screen.queryByRole('button', { name: 'Delete model' })];

it('offers neither on one of the pair, and both on any other model', () => {
  const unmount = open(true);
  expect(offered()).toEqual([null, null]);
  unmount();
  open(false);
  expect(offered().every(Boolean)).toBe(true);
});
