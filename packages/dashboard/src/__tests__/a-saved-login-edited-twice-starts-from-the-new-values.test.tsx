// After an edit of a saved login is saved, Show and the next Edit read the stored values again.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';

const stored = vi.hoisted(() => ({ api_key: 'old-key' }));

vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  listCredentials: vi.fn(async () => ({ ok: true, data: { credentials: [{ id: 'c1', service_name: 'weather', description: null, access_count: 0, last_accessed_at: null }] } })),
  revealCredential: vi.fn(async () => ({ ok: true, data: { credentials: { ...stored } } })),
  updateCredentialApi: vi.fn(async (_id: string, input: { credentials: { api_key: string } }) => {
    stored.api_key = input.credentials.api_key;
    return { ok: true, data: {} };
  }),
}));
vi.mock('../hooks/useToast', () => ({
  useToast: () => ({ info: () => {}, error: () => {} }),
  ToastProvider: ({ children }: { children: ReactElement }) => children,
}));

import { CredentialsPanel } from '../components/CredentialsPanel';
import { allByTip } from './helpers/by-tip';

const openEdit = async () => {
  fireEvent.click(allByTip(/^More for weather/)[0]!);
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
  return (await screen.findByLabelText('Field value')) as HTMLInputElement;
};

describe('a saved login edited twice', () => {
  it('starts the second edit from the new value', async () => {
    render(<CredentialsPanel />);
    await screen.findByText('weather');
    fireEvent.change(await openEdit(), { target: { value: 'new-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByLabelText('Field value')).toBeNull());
    await screen.findByText('weather');
    expect((await openEdit()).value).toBe('new-key');
  });
});
