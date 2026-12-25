// When a reload brings a new suggested context, or a limit saved elsewhere, the box shows it and leaving stores nothing.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { Model } from '@dojo/shared';

vi.mock('../../../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../../../lib/api')),
  updateModelNumCtx: vi.fn(async () => ({ ok: true, data: {} })),
  updateModelLimits: vi.fn(async () => ({ ok: true, data: {} })),
}));
vi.mock('../../../hooks/useToast', () => ({
  useToast: () => ({ success: () => {}, error: () => {} }),
  ToastProvider: ({ children }: { children: ReactElement }) => children,
}));

import * as api from '../../../lib/api';
import { ModelRow } from '../ModelRows';

const model = (numCtxRecommended: number, maxOutputTokens?: number) => ({
  id: 'm1', providerId: 'p', name: 'Some Model', apiModelId: 'some-model', capabilities: ['chat'], contextWindow: 131_072,
  inputCostPerM: 0, outputCostPerM: 0, pricingUnit: 'token', priceUnknown: false, isEnabled: true,
  numCtxOverride: null, numCtxRecommended, maxOutputTokens,
} as unknown as Model);
const row = (recommended: number, maxReply?: number) => (
  <ModelRow model={model(recommended, maxReply)} providerType="ollama" isPrimaryModel={false} onToggle={() => {}} onPricingChange={() => {}} />
);

describe('a new suggested context', () => {
  it('replaces the number in the box, which is not stored as the owner\'s', () => {
    const view = render(row(8192));
    fireEvent.click(screen.getByRole('button', { name: 'Some Model' }));
    view.rerender(row(32768));
    const box = screen.getByLabelText('Context', { selector: 'input' }) as HTMLInputElement;
    expect(box.value).toBe('32768');
    fireEvent.blur(box);
    expect(api.updateModelNumCtx).not.toHaveBeenCalled();
  });

  it('and so does a Max reply that changed while the row was folded', () => {
    const view = render(row(8192, 16000));
    const name = screen.getByRole('button', { name: 'Some Model' });
    fireEvent.click(name);
    fireEvent.click(name);
    view.rerender(row(8192, 64000));
    fireEvent.click(name);
    const box = screen.getByLabelText('Max reply in tokens') as HTMLInputElement;
    expect(box.value).toBe('64000');
    fireEvent.blur(box);
    expect(api.updateModelLimits).not.toHaveBeenCalled();
  });
});
