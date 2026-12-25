import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value };
});

import * as api from '../lib/api';
import { ProvidersTab } from '../components/settings/ProvidersTab';
import { ModelsTab } from '../components/settings/ModelsTab';

afterEach(() => { vi.clearAllMocks(); });

describe.each([['Providers', ProvidersTab], ['Models', ModelsTab]] as const)('the %s tab when the provider read fails', (_name, Tab) => {
  it('says so with a Retry, and says "No providers yet" only once a read found none', async () => {
    vi.mocked(api).getProviders.mockResolvedValueOnce({ ok: false, error: 'box down' });
    render(<MemoryRouter><Tab /></MemoryRouter>);
    expect(await screen.findByText(/Could not load the providers.*box down/)).toBeTruthy();
    expect(screen.queryByText(/No providers yet/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/No providers yet/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/Could not load/)).toBeNull());
  });
});
