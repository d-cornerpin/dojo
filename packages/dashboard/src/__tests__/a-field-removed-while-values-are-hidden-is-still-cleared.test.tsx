// Hide pressed during an edit: a field removed afterwards is still sent as cleared.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  listCredentials: vi.fn(async () => ({ ok: true, data: { credentials: [{ id: 'c1', service_name: 'weather', description: null, access_count: 0, last_accessed_at: null }] } })),
  revealCredential: vi.fn(async () => ({ ok: true, data: { credentials: { api_key: 'k', account: 'a' } } })),
  updateCredentialApi: vi.fn(async () => ({ ok: true, data: {} })),
}));
vi.mock('../hooks/useToast', () => ({
  useToast: () => ({ info: () => {}, error: () => {} }),
  ToastProvider: ({ children }: { children: ReactElement }) => children,
}));

import * as api from '../lib/api';
import { CredentialsPanel } from '../components/CredentialsPanel';
import { allByTip } from './helpers/by-tip';

describe('a field removed while the values are hidden', () => {
  it('is sent as cleared', async () => {
    render(<CredentialsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show' }));
    await screen.findByRole('button', { name: 'Hide' });
    fireEvent.click(allByTip(/^More for weather/)[0]!);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await screen.findAllByLabelText('Field value');
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    fireEvent.click(allByTip(/^Remove field/)[1]!);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateCredentialApi).toHaveBeenCalledWith('c1', { credentials: { api_key: 'k', account: null }, description: '' }));
  });
});
