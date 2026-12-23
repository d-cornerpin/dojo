// Setup's model lists say which provider a model comes from, so two of the same name can be told apart.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const model = (id: string, providerId: string) => ({ id, name: 'M1', apiModelId: id, providerId, capabilities: ['chat'], isEnabled: true, inputCostPerM: 1 });
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getModels: vi.fn(async () => ({ ok: true, data: [model('a', 'p1'), model('b', 'p2')] })),
    getProviders: vi.fn(async () => ({ ok: true, data: [{ id: 'p1', name: 'First' }, { id: 'p2', name: 'Second' }] })),
    getSetting: vi.fn(async () => ({ ok: true, data: { value: null } })),
  });
});

vi.mock('../hooks/useToast', () => ({ useToast: () => ({}) }));

import { PrimaryAgentStep, PMAgentStep } from '../pages/Setup';

describe('setup model lists', () => {
  it.each([['main agent', PrimaryAgentStep], ['project manager', PMAgentStep]])('name the provider for the %s', async (_role, Step) => {
    render(<Step />);
    expect(await screen.findByRole('option', { name: 'M1 (First)' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'M1 (Second)' })).toBeTruthy();
  });
});
