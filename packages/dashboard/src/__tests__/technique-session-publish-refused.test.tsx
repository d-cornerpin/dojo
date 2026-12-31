import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {}, () => ({ ok: false, error: 'unmocked' }));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  const stable = fakeUseWebSocket();
  return { useWebSocket: () => stable, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
const navigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('react-router-dom');
  return { ...actual, useNavigate: () => navigate };
});

import * as api from '../lib/api';
import { TechniqueSessionProvider, useTechniqueSession } from '../components/TechniqueSessionProvider';
import { TechniqueMatDock } from '../components/TechniqueMatDock';
import type { TechniqueSessionApi } from '../components/TechniqueSessionProvider';

let session: TechniqueSessionApi;
const Probe = () => { session = useTechniqueSession(); return null; };

beforeEach(() => {
  resetFrames();
  navigate.mockClear();
  vi.mocked(api).getSetting.mockResolvedValue({ ok: true, data: { key: 'k', value: '' } } as never);
  vi.mocked(api).getChatHistory.mockResolvedValue({ ok: true, data: [] } as never);
  vi.mocked(api).request.mockImplementation((async (path: string, opts?: { method?: string }) => {
    if (path.endsWith('/publish')) return { ok: false, error: 'needs setup' };
    if (path === '/techniques/t1' && opts?.method === 'PUT') return { ok: true, data: {} };
    return { ok: false, error: 'not needed' };
  }) as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('publishing a technique', () => {
  it('stays on the Mat and says so when the publish call is refused', async () => {
    render(<MemoryRouter><TechniqueSessionProvider><Probe /></TechniqueSessionProvider></MemoryRouter>);
    act(() => { session.start('edit', 't1'); });
    await waitFor(() => expect(session.ready).toBe(true));
    act(() => { session.handleCanvasChange({ displayName: 'My technique' }); });
    await act(async () => { await session.saveTechnique(true); });
    expect(session.error).toContain('could not publish');
    expect(session.error).toContain('needs setup');
    expect(navigate).not.toHaveBeenCalledWith('/techniques/t1');
  });
});

describe('publishing a learned draft from the Mat', () => {
  // The stored draft: a write to it gives it another revision, as on the server.
  const stored = (revision: string) => {
    const at = { revision };
    vi.mocked(api).request.mockImplementation((async (path: string, opts?: { method?: string }) => {
      if (opts?.method === 'PUT') at.revision += '+saved';
      if (path === '/techniques/t1' && !opts) {
        return { ok: true, data: { id: 't1', name: 'Compare dates', instructions: 'Compare', state: 'draft', learnedFrom: 'batch-1', reviewRevision: at.revision } };
      }
      return { ok: true, data: {} };
    }) as never);
    return at;
  };
  const open = async () => {
    render(<MemoryRouter><TechniqueSessionProvider><Probe /><TechniqueMatDock /></TechniqueSessionProvider></MemoryRouter>);
    act(() => { session.start('edit', 't1'); });
    await waitFor(() => expect(session.canvas.displayName).toBe('Compare dates'));
    act(() => { session.handleCanvasChange({ description: 'What the owner typed' }); });
  };
  const sent = (method: string) => vi.mocked(api).request.mock.calls.filter(([, o]) => (o as RequestInit | undefined)?.method === method);

  it('approves the draft as its own save left it', async () => {
    stored('r1');
    await open();
    expect(screen.getByText('Learned draft')).toBeTruthy();
    await act(async () => { await session.saveTechnique(true); });
    expect(sent('POST').filter(([path]) => path.endsWith('/publish')))
      .toEqual([['/techniques/t1/publish', { method: 'POST', headers: { 'X-Technique-Review': 'r1+saved' } }]]);
    expect(navigate).toHaveBeenCalledWith('/techniques/t1');
  });

  it('neither saves nor publishes when the draft changed since the Mat read it', async () => {
    const at = stored('r1');
    await open();
    at.revision = 'r2';
    await act(async () => { await session.saveTechnique(true); });
    expect(session.error).toContain('changed since you opened it');
    expect(sent('PUT')).toEqual([]);
    expect(sent('POST').filter(([path]) => path.endsWith('/publish'))).toEqual([]);
  });
});
