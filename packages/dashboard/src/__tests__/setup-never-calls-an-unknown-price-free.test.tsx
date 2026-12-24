// Setup marks a model free only when its price is known to be zero.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const model = (id: string, name: string, cost: number | null) => ({ id, name, apiModelId: id, providerId: 'p1', capabilities: ['chat'], isEnabled: true, inputCostPerM: cost, outputCostPerM: cost, priceUnknown: cost === null });
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getModels: vi.fn(async () => ({ ok: true, data: [model('a', 'Local', 0), model('b', 'Unpriced', null)] })),
    getProviders: vi.fn(async () => ({ ok: true, data: [{ id: 'p1', name: 'First' }] })),
    getSetting: vi.fn(async () => ({ ok: true, data: { value: null } })),
    browseProviderModels: vi.fn(async () => ({ ok: true, data: [{ apiModelId: 'x', name: 'Listed', inputCostPerM: null, outputCostPerM: null, priceAvailable: false }] })),
  });
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({}) }));

import { PMAgentStep, SetupBrowseModels } from '../pages/Setup';

describe('an unknown price in setup', () => {
  it('is not marked free in a model picker', async () => {
    render(<PMAgentStep />);
    expect(await screen.findByRole('option', { name: 'Local (First), free' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Unpriced (First)' })).toBeTruthy();
  });

  it('reads "No price listed" in a search result', async () => {
    render(<SetupBrowseModels providerId="p1" providerName="First" onModelsAdded={() => {}} />);
    fireEvent.change(screen.getByLabelText('Search First models'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText(/No price listed/)).toBeTruthy();
    expect(screen.queryByText(/Free/)).toBeNull();
  });
});
