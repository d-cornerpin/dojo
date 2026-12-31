// The import's wait for the restarted Dojo is still live after a double mount, so it really waits.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { StrictMode, type ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return { ...actual, request: vi.fn(), getVersion: vi.fn(async () => ({ ok: true, data: { version: '1.0.0' } })) };
});
const seen = vi.hoisted(() => ({ signal: null as AbortSignal | null }));
vi.mock('../lib/wait-for-restart', () => ({
  waitForRestart: (o: { signal: AbortSignal }) => { seen.signal = o.signal; return new Promise(() => {}); },
}));
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { ImportWizard } from '../components/ImportWizard';

vi.mocked(api.request).mockImplementation((async (path: string) => {
  if (path === '/migration/preflight') {
    return { ok: true, data: {
      manifest: { contents: { database_size_bytes: 0, agents_count: 0, techniques_count: 0, vault_entries_count: 0, providers: [], ollama_models: [] } },
      integrityOk: true, passwordOk: true, diskOk: true, freeBytes: 1e9,
    } };
  }
  if (path === '/migration/import') return { ok: true, data: { checks: [] } };
  return { ok: true, data: { exported_from: { hostname: 'old-mac' }, contents: {} } };
}) as never);

describe('the import restart wait', () => {
  it('is not already stopped when the wizard was mounted twice', async () => {
    const { container } = render(<StrictMode><ImportWizard /></StrictMode>);
    fireEvent.change(container.querySelector('input[type=file]') as HTMLInputElement, { target: { files: [new File(['x'], 'dojo.zip')] } });
    await waitFor(() => expect(screen.getByText('dojo.zip')).toBeTruthy());
    fireEvent.change(container.querySelector('input[type=password]') as HTMLInputElement, { target: { value: 'longenough1' } });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Scan' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Scan' }));
    await waitFor(() => expect(screen.getByText('File check')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(seen.signal).not.toBeNull());
    expect(seen.signal?.aborted).toBe(false);
  });
});
