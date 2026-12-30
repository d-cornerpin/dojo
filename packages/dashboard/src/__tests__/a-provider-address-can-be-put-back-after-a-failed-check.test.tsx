// Editing a provider whose check failed: the old address can be typed back and is sent, and Save tries again.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const server = vi.hoisted(() => ({ baseUrl: '' }));
const OLD = 'http://old.example.com/v1';
const NEW = 'http://new.example.com/v1';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getProviders: vi.fn(async () => ({ ok: true, data: [{
      id: 'box', name: 'Box', type: 'openai-compatible', baseUrl: server.baseUrl, behavesLike: null, authType: 'none',
      isValidated: true, firstChunkTimeoutMs: null, streamIdleTimeoutMs: null, prefillTokensPerSec: null,
    }] })),
    updateProvider: vi.fn(async (_id: string, edit: { baseUrl: string }) => {
      server.baseUrl = edit.baseUrl;
      return { ok: true, data: {}, revalidationRequired: true };
    }),
    validateProvider: vi.fn(async () => ({ ok: false, error: 'no answer' })),
  });
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const t = fakeToast();
  return { useToast: () => t.value };
});

import * as api from '../lib/api';
import { ProvidersTab } from '../components/settings/ProvidersTab';

const saveAddress = async (from: string, to: string): Promise<void> => {
  fireEvent.change(screen.getByDisplayValue(from), { target: { value: to } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
};
const openWithFailedCheck = async (): Promise<void> => {
  render(<ProvidersTab />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  await saveAddress(OLD, NEW);
  await screen.findByText(/the connection did not answer/);
};

beforeEach(() => { server.baseUrl = OLD; vi.clearAllMocks(); });

describe('a provider address whose check failed', () => {
  it('can be put back', async () => {
    await openWithFailedCheck();
    await waitFor(() => expect(api.getProviders).toHaveBeenCalledTimes(2));
    await saveAddress(NEW, OLD);
    await waitFor(() => expect(api.updateProvider).toHaveBeenLastCalledWith('box', { baseUrl: OLD }));
    await screen.findByText(/the connection did not answer/);
    expect(server.baseUrl).toBe(OLD);
  });

  it('is checked again when Save is pressed with nothing changed', async () => {
    await openWithFailedCheck();
    await waitFor(() => expect(api.getProviders).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.validateProvider).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });
});
