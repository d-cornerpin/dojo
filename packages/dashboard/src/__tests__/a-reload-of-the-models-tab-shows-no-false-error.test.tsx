// While the Models tab reads again after a change, it does not say the main agent's model could not be read.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import type { ReactElement } from 'react';

const reads = vi.hoisted(() => ({ agent: 0 }));

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const model = { id: 'm1', providerId: 'p1', name: 'Some Model', apiModelId: 'some-model', capabilities: ['chat'], contextWindow: 131_072, inputCostPerM: 1, outputCostPerM: 1, pricingUnit: 'token', isEnabled: true };
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getSetting: vi.fn(async () => ({ ok: true, data: { value: null } })),
    getModels: vi.fn(async () => ({ ok: true, data: [model] })),
    getProviders: vi.fn(async () => ({ ok: true, data: [{ id: 'p1', name: 'First', type: 'openai', isValidated: true }] })),
    // The first read answers; the one after the change is still on its way.
    getAgent: vi.fn(() => (++reads.agent === 1 ? Promise.resolve({ ok: true, data: { modelId: 'm1' } }) : new Promise(() => {}))),
    updateModelCapabilities: vi.fn(async () => ({ ok: true, data: {} })),
  });
});
vi.mock('../hooks/useToast', () => ({
  useToast: () => ({ success: () => {}, error: () => {}, info: () => {} }),
  ToastProvider: ({ children }: { children: ReactElement }) => children,
}));
vi.mock('../components/settings/CapabilityModelCards', () => ({
  FallbackVisionModelCard: () => null, ImageGenModelCard: () => null, VideoGenModelCard: () => null,
  AudioGenModelCard: () => null, MusicGenModelCard: () => null, TranscriptionModelCard: () => null,
}));

import { ModelsTab } from '../components/settings/ModelsTab';

describe('a reload of the Models tab', () => {
  it('shows no error about the main agent\'s model', async () => {
    render(<ModelsTab />);
    fireEvent.click(await screen.findByRole('button', { name: /First/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Some Model' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vision' }));
    await waitFor(() => expect(reads.agent).toBe(2));
    await act(async () => {});
    expect(screen.queryByText(/Could not read the main agent/)).toBeNull();
  });
});
