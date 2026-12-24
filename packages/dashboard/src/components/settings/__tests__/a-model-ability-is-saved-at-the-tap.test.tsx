// A model's abilities are saved as they are tapped, and follow the model when the server's change.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { Model } from '@dojo/shared';

vi.mock('../../../hooks/useToast', () => ({
  useToast: () => ({ success: () => {}, error: () => {} }),
  ToastProvider: ({ children }: { children: ReactElement }) => children,
}));
vi.mock('../../../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../../lib/api');
  return { ...actual, updateModelCapabilities: vi.fn(async () => ({ ok: true, data: {} })) };
});

import * as api from '../../../lib/api';
import { ModelRow } from '../ModelRows';

const row = (capabilities: string[]) => (
  <ModelRow
    model={{
      id: 'm1', providerId: 'p', name: 'Some Model', apiModelId: 'some-model', capabilities, contextWindow: 131_072,
      inputCostPerM: 1, outputCostPerM: 2, pricingUnit: 'token', isEnabled: true,
    } as unknown as Model}
    providerType="openai-compatible" isPrimaryModel={false} onToggle={() => {}} onPricingChange={() => {}}
  />
);
const on = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-pressed') === 'true';

describe('a model ability', () => {
  it('is saved at the tap, with no Save to press', () => {
    render(row(['tools']));
    fireEvent.click(screen.getByRole('button', { name: 'Some Model' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vision' }));
    expect(api.updateModelCapabilities).toHaveBeenCalledWith('m1', ['tools', 'vision']);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('follows the model when its abilities change under an open row', () => {
    const { rerender } = render(row(['tools']));
    fireEvent.click(screen.getByRole('button', { name: 'Some Model' }));
    rerender(row(['vision']));
    expect(on('Vision')).toBe(true);
    expect(on('Tools')).toBe(false);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
