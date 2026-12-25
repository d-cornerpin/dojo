// What was chosen or typed under one provider type is not sent once another type is chosen.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { AddProviderForm } from '../components/settings/ProvidersTab';

const select = (name: string, value: string) => fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } });
const fill = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const add = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(api.createProvider).toHaveBeenCalled());
  return vi.mocked(api.createProvider).mock.calls[0]![0];
};

beforeEach(() => {
  vi.mocked(api.createProvider).mockReset().mockResolvedValue({ ok: false, error: 'stop here' } as never);
  render(<AddProviderForm onAdded={() => {}} onCancel={() => {}} />);
});

describe('changing the provider type', () => {
  it('leaves the sign-in choice of the other type behind', async () => {
    select('Sign in with', 'agent-sdk');
    select('Type', 'openai');
    fill(/API key/, 'sk-test');
    expect(await add()).toMatchObject({ authType: 'api_key', credential: 'sk-test' });
  });

  it('leaves the key typed for the other service behind', async () => {
    fill(/API key/, 'sk-first-service');
    select('Type', 'manual');
    fill(/Base URL/, 'http://localhost:8000/v1');
    const sent = await add();
    expect(sent.authType).toBe('none');
    expect(sent.credential).toBeUndefined();
  });

  it('leaves the waiting times of the manual form behind', async () => {
    select('Type', 'manual');
    fireEvent.click(screen.getByRole('button', { name: /Waiting times/ }));
    fill(/first word/, '600');
    select('Type', 'openai');
    fill(/API key/, 'sk-test');
    expect(await add()).not.toHaveProperty('firstChunkTimeoutMs');
  });
});
