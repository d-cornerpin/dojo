import { describe, it, expect, vi } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {}, () => ({ ok: false, error: 'unmocked' }));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  const stable = fakeUseWebSocket();
  return { useWebSocket: () => stable, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { TechniqueSessionProvider, useTechniqueSession } from '../components/TechniqueSessionProvider';
import type { TechniqueSessionApi } from '../components/TechniqueSessionProvider';

let session: TechniqueSessionApi;
const Probe = () => { session = useTechniqueSession(); return null; };

describe('opening a technique while the Trainer is busy', () => {
  it('says that the fresh start was refused', async () => {
    vi.mocked(api).getSetting.mockResolvedValue({ ok: true, data: { key: 'k', value: 'trainer' } } as never);
    vi.mocked(api).getChatHistory.mockResolvedValue({ ok: true, data: [] } as never);
    vi.mocked(api).request.mockImplementation((async (path: string) =>
      path.endsWith('/new-session') ? { ok: false, error: 'it is in a live turn' }
        : path === '/techniques/t1' ? { ok: true, data: { id: 't1', name: 'T', files: [] } }
        : { ok: false, error: 'not needed' }) as never);
    render(<MemoryRouter><TechniqueSessionProvider><Probe /></TechniqueSessionProvider></MemoryRouter>);
    await waitFor(() => expect(vi.mocked(api).getSetting).toHaveBeenCalled());
    await act(async () => { session.start('edit', 't1'); });
    await waitFor(() => expect(session.ready).toBe(true));
    expect(session.error).toContain('earlier conversation');
    expect(session.error).toContain('live turn');
  });
});
