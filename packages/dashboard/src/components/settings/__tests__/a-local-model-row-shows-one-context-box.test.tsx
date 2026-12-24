// A local Ollama model's row shows one Context box, the window its calls carry; other rows keep their one box.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { Model } from '@dojo/shared';

vi.mock('../../../hooks/useToast', () => ({
  useToast: () => ({ success: () => {}, error: () => {} }),
  ToastProvider: ({ children }: { children: ReactElement }) => children,
}));

import { ModelRow } from '../ModelRows';

const model = (over: Partial<Model>): Model => ({
  id: 'm1', providerId: 'prov', name: 'Some Model', apiModelId: 'some-model', capabilities: ['chat'],
  contextWindow: 131_072, maxOutputTokens: null, inputCostPerM: 0, outputCostPerM: 0,
  pricingUnit: 'token', costPerUnit: null, costPerMegapixel: null, priceUnknown: false,
  isEnabled: true, thinkingEnabled: true, numCtxOverride: null, numCtxRecommended: 8192,
  generationParams: null, voiceCatalog: null, createdAt: '', updatedAt: '',
  ...over,
} as Model);

const draw = (m: Model, providerType: string) => {
  render(<ModelRow model={m} providerType={providerType} isPrimaryModel={false} onToggle={() => {}} onPricingChange={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Some Model' }));
};

describe('a model row shows one Context box', () => {
  it('an Ollama row shows one, holding the window its calls carry', () => {
    draw(model({}), 'ollama');
    const boxes = screen.getAllByLabelText(/^Context$/);
    expect(boxes).toHaveLength(1);
    expect((boxes[0] as HTMLInputElement).value).toBe('8192');
  });

  it('a row of another provider shows one, holding the model window', () => {
    draw(model({ contextWindow: 262_144 }), 'openai-compatible');
    const boxes = screen.getAllByLabelText(/^Context$/);
    expect(boxes).toHaveLength(1);
    expect((boxes[0] as HTMLInputElement).value).toBe('262144');
  });

  it('on an Ollama row whose window is not reported, the note lands the cursor in that one box', () => {
    draw(model({ contextWindow: null }), 'ollama');
    fireEvent.click(screen.getByRole('button', { name: /context not reported by the provider/i }));
    expect(document.activeElement).toBe(screen.getByLabelText(/^Context$/));
  });
});
