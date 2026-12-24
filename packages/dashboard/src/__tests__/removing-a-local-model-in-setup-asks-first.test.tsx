// Remove on an installed model asks in its row, and a refusal is told there.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const deletes = vi.hoisted(() => ({ asked: 0 }));
vi.mock('../lib/api', async () => {
  const there = { installed: true, version: '22', running: true };
  return {
    ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
    request: vi.fn(async (path: string, init?: { method?: string }) => {
      if (init?.method === 'DELETE') { deletes.asked++; return { ok: false, error: 'The model is in use.' }; }
      if (path.endsWith('/deps/check')) return { ok: true, data: { node: there, brew: there, ollama: there, cliclick: there, playwright: there, nomic: there, gws: there, gcloud: there } };
      return { ok: true, data: path.endsWith('/ollama/models') ? [{ name: 'llama3.3', size: 1 }] : {} };
    }),
  };
});
vi.mock('../components/settings/StandardModels', () => ({ StandardModels: () => null }));

import { SetupDeps } from '../components/SetupDeps';

it('asks, and says why when the server refuses', async () => {
  render(<SetupDeps />);
  fireEvent.click(await screen.findByRole('button', { name: 'Remove llama3.3' }));
  expect(deletes.asked).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  await screen.findByText('The model is in use.');
  expect(deletes.asked).toBe(1);
});
