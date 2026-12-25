// First setup with Ollama installed but slow to start: the row offers Start, and Next opens once it runs.
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const ollama = vi.hoisted(() => ({ running: false, starts: 0 }));
vi.mock('../lib/api', async () => {
  const there = { installed: true, version: '22' };
  return {
    ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
    request: vi.fn(async (path: string) => {
      // The second start is the one that takes.
      if (path.endsWith('/ollama-start') && ++ollama.starts === 2) ollama.running = true;
      if (path.endsWith('/deps/check')) return { ok: true, data: { node: there, brew: there, ollama: { installed: true, running: ollama.running }, cliclick: there, playwright: there, nomic: there } };
      return { ok: true, data: path.endsWith('/ollama/models') ? [] : {} };
    }),
  };
});
vi.mock('../components/settings/StandardModels', () => ({ StandardModels: () => null }));

import { SetupDeps } from '../components/SetupDeps';

it('starts Ollama from the row and lets setup go on', { timeout: 15_000 }, async () => {
  const onReady = vi.fn();
  render(<SetupDeps onReady={onReady} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Start Ollama' }, { timeout: 6000 }));
  await waitFor(() => expect(onReady).toHaveBeenLastCalledWith(true), { timeout: 6000 });
  expect(screen.queryByRole('button', { name: 'Start Ollama' })).toBeNull();
});
