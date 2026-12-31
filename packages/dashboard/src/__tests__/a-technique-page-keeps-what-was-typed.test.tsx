// Closing the technique page loses nothing typed on the Mat: it is there when that technique is
// opened again, another technique starts clean, and Clear starts a new one over.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const request = vi.hoisted(() => vi.fn());
const getSetting = vi.hoisted(() => vi.fn());
const getChatHistory = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return { ...actual, request, getSetting, getChatHistory };
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  const stable = fakeUseWebSocket();
  return { useWebSocket: () => stable };
});
vi.mock('../components/RightDockProvider', () => ({ useRightDock: () => ({ open: () => {}, close: () => {} }) }));

import { emitFrame } from './helpers/frames';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { TechniqueMatDock } from '../components/TechniqueMatDock';
import { TechniqueSessionRoute } from '../pages/TechniqueSessionRoute';
import { Routes, Route, Link } from 'react-router-dom';

const name = () => screen.getByPlaceholderText('e.g. Git Branch Cleanup') as HTMLInputElement;
const go = (to: string) => act(async () => { fireEvent.click(screen.getByText(to)); });

async function open() {
  render(
    <MemoryRouter>
      <TechniqueSessionProvider>
        {['/away', '/techniques/new', '/techniques/t1/edit'].map((to) => <Link key={to} to={to}>{to}</Link>)}
        <Routes>
          <Route path="techniques/new" element={<TechniqueSessionRoute />} />
          <Route path="techniques/:id/edit" element={<TechniqueSessionRoute />} />
          <Route path="*" element={null} />
        </Routes>
        <TechniqueMatDock />
      </TechniqueSessionProvider>
    </MemoryRouter>,
  );
  await go('/techniques/new');
}

beforeEach(() => {
  getSetting.mockResolvedValue({ ok: true, data: { key: 'k', value: 'trainer-1' } });
  getChatHistory.mockResolvedValue({ ok: true, data: [] });
  request.mockImplementation(async (path: string) => path === '/techniques/t1'
    ? { ok: true, data: { id: 't1', name: 'Stored', description: 'd', tags: [], instructions: 'i', state: 'draft', files: [] } }
    : { ok: true, data: {} });
});

describe('the technique page', () => {
  it('keeps a new technique through a close, and Clear starts over', async () => {
    await open();
    fireEvent.change(name(), { target: { value: 'By hand' } });
    await go('/away');
    await go('/techniques/new');
    expect(name().value).toBe('By hand');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(name().value).toBe('');
  });

  it('keeps an edit of a stored technique, and another one opens as stored', async () => {
    await open();
    await go('/techniques/t1/edit');
    await waitFor(() => expect(name().value).toBe('Stored'));
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
    fireEvent.change(name(), { target: { value: 'Renamed' } });
    await go('/away');
    await go('/techniques/t1/edit');
    await waitFor(() => expect(name().value).toBe('Renamed'));
    await go('/techniques/new');
    expect(name().value).toBe('');
  });

  it('does not save a kept edit while the stored technique cannot be read', async () => {
    await open();
    await go('/techniques/t1/edit');
    await waitFor(() => expect(name().value).toBe('Stored'));
    fireEvent.change(name(), { target: { value: 'Renamed' } });
    await go('/away');
    request.mockResolvedValue({ ok: false, error: 'offline' });
    await go('/techniques/t1/edit');
    await screen.findByText(/could not be loaded/);
    expect(name().value).toBe('Renamed');
    for (const b of screen.getAllByRole('button', { name: /save|publish/i })) expect((b as HTMLButtonElement).disabled).toBe(true);
  });

  it('after Clear, saves a new technique and not over the one the Trainer had made', async () => {
    await open();
    // Sent again until the Mat shows it: the Mat hears it only once it has learned which agent is the Trainer.
    await waitFor(() => {
      act(() => emitFrame('chat:tool_call', { agentId: 'trainer-1', tool: 'save_technique', args: { name: 'first', display_name: 'First' } }));
      expect(name().value).toBe('First');
    });
    request.mockImplementation(async (path: string) => path === '/techniques/first' ? { ok: false, error: 'offline' } : { ok: true, data: { id: 'second' } });
    await act(async () => { emitFrame('technique:created', { data: { id: 'first' } }); });
    await screen.findByText(/could not be loaded/);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    fireEvent.change(name(), { target: { value: 'Second' } });
    request.mockClear();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^save/i })); });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save draft' }) as HTMLButtonElement).disabled).toBe(false));
    expect(request.mock.calls.map(([path, init]) => `${init?.method} ${path}`)).toEqual(['POST /techniques']);
  });

  it('a save that answers late does not pull the Mat away from the technique opened since', async () => {
    await open();
    fireEvent.change(name(), { target: { value: 'First' } });
    let answer!: (r: unknown) => void;
    const stored = request.getMockImplementation()!;
    request.mockImplementation((path: string, init?: { method?: string }) => init?.method === 'POST' && path === '/techniques'
      ? new Promise((r) => { answer = r; }) : stored(path));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^save/i })); });
    await go('/techniques/t1/edit');
    await waitFor(() => expect(name().value).toBe('Stored'));
    fireEvent.change(name(), { target: { value: 'Renamed' } });
    await act(async () => { answer({ ok: true, data: { id: 'first' } }); });
    await go('/away');
    await go('/techniques/t1/edit');
    await waitFor(() => expect(name().value).toBe('Renamed'));
  });
});
