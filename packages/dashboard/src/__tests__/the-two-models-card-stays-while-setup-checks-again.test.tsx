// The setup screen checks what is installed twice; the models card stays on screen while the second check runs.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { SetupDeps } from '../components/SetupDeps';

let checks = 0;

beforeEach(() => {
  checks = 0;
  vi.mocked(api.request).mockImplementation((async (path: string) => {
    if (path === '/setup/deps/check') {
      // The third question is the second full check: its answer never comes.
      if (++checks === 3) return new Promise(() => {});
      const yes = { installed: true };
      return { ok: true, data: { node: { installed: true, version: 'v22' }, brew: yes, ollama: { installed: true, running: true }, playwright: yes, nomic: yes } };
    }
    if (path === '/setup/ollama/models') return { ok: true, data: [] };
    return { ok: true, data: {} };
  }) as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe("setup: the Dojo's two models card", () => {
  it('stays put while what is installed is checked again', async () => {
    render(<SetupDeps />);
    await waitFor(() => expect(checks).toBe(3));
    expect(screen.getByText("Dojo's two models")).toBeTruthy();
  });
});
