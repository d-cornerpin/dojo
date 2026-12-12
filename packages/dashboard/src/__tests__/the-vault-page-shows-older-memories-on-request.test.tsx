// The vault list keeps asking a page wider on "Show older", and a filter change or a new
// search word starts the pages over at the first page.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function'
      ? vi.fn(async () => ({ ok: true, data: [] }))
      : actual[key];
  }
  stub.getToken = vi.fn(() => null);
  stub.clearToken = vi.fn(() => undefined);
  return stub;
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  const stable = fakeUseWebSocket();
  return { useWebSocket: () => stable, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return {
    useToast: () => stub.value,
    ToastProvider: ({ children }: { children: ReactElement }) => children,
  };
});

import * as api from '../lib/api';
import { Memory } from '../pages/Memory';

const entry = (id: string) => ({ id, title: `ROW-${id}`, content: `ROW-${id}`, type: 'fact', tags: [] }) as never;
const rows = (n: number) => Array.from({ length: n }, (_, i) => entry(String(i)));
const mocked = () => vi.mocked(api);
const pressShowOlder = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Show older' }));
};

beforeEach(() => {
  resetFrames();
  mocked().getAgents.mockResolvedValue({ ok: true, data: [] } as never);
  mocked().getSetting.mockResolvedValue({ ok: false, error: 'x' } as never);
  mocked().getVaultStats.mockResolvedValue({ ok: false, error: 'x' } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('the vault page shows older memories on request', () => {
  it('asks a page wider when "Show older" is pressed on a full page', async () => {
    mocked().getVaultEntries.mockImplementation(((q: { limit?: number }) =>
      Promise.resolve({ ok: true, data: rows(q.limit ?? 0) })) as never);
    render(<Memory />);
    expect(await screen.findByRole('button', { name: 'Show older' })).toBeTruthy();
    await pressShowOlder();
    await waitFor(() => expect(mocked().getVaultEntries).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 200 })));
  });

  it('hides "Show older" once an answer brings fewer rows than the page width', async () => {
    mocked().getVaultEntries.mockImplementation(((q: { limit?: number }) =>
      Promise.resolve({ ok: true, data: rows(q.limit === 200 ? 150 : 100) })) as never);
    render(<Memory />);
    await pressShowOlder();
    await waitFor(() => expect(mocked().getVaultEntries).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 200 })));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull());
  });

  it('starts the pages over at the first width when the type filter changes', async () => {
    mocked().getVaultEntries.mockImplementation(((q: { limit?: number }) =>
      Promise.resolve({ ok: true, data: rows(q.limit ?? 0) })) as never);
    render(<Memory />);
    await pressShowOlder();
    await waitFor(() => expect(mocked().getVaultEntries).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 200 })));
    fireEvent.change(screen.getByLabelText('Type filter'), { target: { value: 'fact' } });
    await waitFor(() => expect(mocked().getVaultEntries).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 100 })));
  });

  it('starts the pages over at the first width when a search word is typed', async () => {
    mocked().getVaultEntries.mockImplementation(((q: { limit?: number }) =>
      Promise.resolve({ ok: true, data: rows(q.limit ?? 0) })) as never);
    render(<Memory />);
    await pressShowOlder();
    await waitFor(() => expect(mocked().getVaultEntries).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 200 })));
    fireEvent.change(screen.getByLabelText('Search vault'), { target: { value: 'old' } });
    await waitFor(() => expect(mocked().getVaultEntries).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 100 })));
  });
});