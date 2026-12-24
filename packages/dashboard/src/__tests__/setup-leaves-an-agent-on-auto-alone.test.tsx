// Walking through Setup again does not take the main agent off Auto, and an agent that cannot be read is not guessed at.
import { it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';

const agent = vi.hoisted(() => ({ answer: {} as unknown }));
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getModels: vi.fn(async () => ({ ok: true, data: [{ id: 'm1', name: 'M1', apiModelId: 'm1', providerId: 'p', isEnabled: true }] })),
    getSetting: vi.fn(async () => ({ ok: true, data: { value: 'scout' } })),
    getAgent: vi.fn(async () => agent.answer),
    request: vi.fn(async () => ({ ok: true, data: {} })),
  });
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({}) }));

import * as api from '../lib/api';
import { PrimaryAgentStep } from '../pages/Setup';
import { pressNext, renderStep } from './helpers/setup-step';

it('Auto stays, and nothing is saved', async () => {
  agent.answer = { ok: true, data: { modelId: 'auto' } };
  const goneOn = vi.fn();
  renderStep(PrimaryAgentStep, goneOn);
  await screen.findByRole('option', { name: 'M1' });
  await pressNext();
  await waitFor(() => expect(goneOn).toHaveBeenCalled());
  expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('auto');
  expect(api.request).not.toHaveBeenCalled();
});

it('an agent that could not be read offers Retry', async () => {
  agent.answer = { ok: false, error: 'down', status: 500 };
  renderStep(PrimaryAgentStep);
  await screen.findByRole('button', { name: 'Retry' });
});
