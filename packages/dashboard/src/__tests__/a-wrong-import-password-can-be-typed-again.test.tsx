// A wrong export password goes back to its field with the file kept, and the next scan goes on.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const contents = { database_size_bytes: 0, agents_count: 0, techniques_count: 0, vault_entries_count: 0, providers: [], ollama_models: [] };
vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  request: vi.fn(async (path: string, init?: { headers?: Record<string, string> }) => (path === '/migration/manifest'
    ? { ok: true, data: { exported_from: { hostname: 'old-mac' }, contents } }
    : { ok: true, data: { manifest: { contents }, integrityOk: true, diskOk: true, freeBytes: 1e9, passwordOk: init?.headers?.['X-Export-Password'] === 'right-one' } })),
}));
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ subscribe: () => () => {} }) }));

import { ImportWizard } from '../components/ImportWizard';

it('a wrong password is typed again, not started over', async () => {
  const { container } = render(<ImportWizard />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'dojo.zip')] } });
  await screen.findByText(/old-mac/);
  fireEvent.change(screen.getByLabelText('Export password'), { target: { value: 'wrong-one' } });
  fireEvent.click(screen.getByRole('button', { name: 'Scan' }));
  await screen.findByText(/not the password of this file/);
  expect(screen.getByText('dojo.zip')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Export password'), { target: { value: 'right-one' } });
  fireEvent.click(screen.getByRole('button', { name: 'Scan' }));
  const go = await screen.findByRole('button', { name: 'Import' }) as HTMLButtonElement;
  await waitFor(() => expect(go.disabled).toBe(false));   // held until the scan is in
});
