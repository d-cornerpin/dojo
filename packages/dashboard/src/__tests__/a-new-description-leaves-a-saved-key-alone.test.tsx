// Saving a login with only its description changed sends none of its fields, so a key changed elsewhere meanwhile stays
// and a value that is not text keeps its form.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  listCredentials: vi.fn(async () => ({ ok: true, data: { credentials: [{ id: 'c1', service_name: 'weather', description: 'old words', access_count: 0, last_accessed_at: null }] } })),
  revealCredential: vi.fn(async () => ({ ok: true, data: { credentials: { api_key: 'k', limits: { day: 5 } } } })),
  updateCredentialApi: vi.fn(async () => ({ ok: true, data: {} })),
}));
vi.mock('../hooks/useToast', () => ({
  useToast: () => ({ info: () => {}, error: () => {} }),
  ToastProvider: ({ children }: { children: ReactElement }) => children,
}));

import * as api from '../lib/api';
import { CredentialsPanel } from '../components/CredentialsPanel';
import { allByTip } from './helpers/by-tip';

describe('a new description', () => {
  it('leaves the saved fields alone', async () => {
    render(<CredentialsPanel />);
    await screen.findByText('weather');
    fireEvent.click(allByTip(/^More for weather/)[0]!);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    fireEvent.change(await screen.findByLabelText('Description'), { target: { value: 'new words' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateCredentialApi).toHaveBeenCalledWith('c1', { credentials: {}, description: 'new words' }));
  });
});
