// A GUESSED FACT SHOWS KEEP: the owner can stand behind a memory an agent noted
// on its own, and the expanded live row of `VaultEntryCard.tsx` offers Keep first.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// The permissive factory the smoke floor uses: every exported FUNCTION answers
// `{ ok: true, data: [] }`, every exported constant stays real.
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import type { VaultEntry } from '../lib/api';
import { VaultEntryCard } from '../components/VaultEntryCard';
import { Memory } from '../pages/Memory';
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
import { ToastProvider } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';
import { vaultEntry } from './helpers/vault-entry';

const mocked = () => vi.mocked(api);

const ENTRY = vaultEntry({ tags: [], source: 'agent' });

const mk = (over: Partial<VaultEntry>): VaultEntry => ({ ...ENTRY, ...over });

// Mount the card and press its body open, which is the only way to reach the
// action row.
const mountOpen = (entry: VaultEntry, onUpdated = vi.fn()) => {
  render(
    <ToastProvider>
      <VaultEntryCard entry={entry} onUpdated={onUpdated} onDeleted={vi.fn()} />
      <Dojo3Notifications />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByText(entry.content));
  return onUpdated;
};

const buttonNames = () =>
  screen.getAllByRole('button').map((b) => b.textContent);

beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('a guessed fact shows Keep', () => {
  it('an agent memory shows Keep first in the live row, and pressing it keeps the memory for the owner', async () => {
    const onUpdated = mountOpen(mk({ source: 'agent' }));
    expect(buttonNames()).toEqual(['Keep', 'Edit', 'Pin', 'Permanent', 'Out of date', 'Delete']);
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(mocked().updateVaultEntry).toHaveBeenCalledWith('entry-1', { keep: true }));
    await waitFor(() => expect(onUpdated).toHaveBeenCalled());
  });

  it('a memory the owner already stands behind shows no Keep', () => {
    mountOpen(mk({ source: 'owner' }));
    expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull();
  });

  it('a memory the owner wrote by hand shows no Keep', () => {
    mountOpen(mk({ agentId: 'manual', agentName: 'Dashboard', source: 'manual' }));
    expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull();
  });

  it('a memory an agent rewrote after reading outside reads "an agent noted this after reading something from outside" and shows Keep', async () => {
    const onUpdated = mountOpen(mk({ agentId: 'manual', agentName: null, source: 'outside' }));
    expect(screen.getByText('an agent noted this after reading something from outside')).toBeTruthy();
    expect(buttonNames()).toEqual(['Keep', 'Edit', 'Pin', 'Permanent', 'Out of date', 'Delete']);
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(mocked().updateVaultEntry).toHaveBeenCalledWith('entry-1', { keep: true }));
    await waitFor(() => expect(onUpdated).toHaveBeenCalled());
  });

  // The permissive factory would hand VaultStats an empty list as its stats object;
  // like the vault list tests, the stats and settings calls answer failure.
  const mountMemoryPage = () => {
    vi.mocked(api.getAgents).mockResolvedValue({ ok: true, data: [] } as never);
    vi.mocked(api.getSetting).mockResolvedValue({ ok: false, error: 'x' } as never);
    vi.mocked(api.getVaultStats).mockResolvedValue({ ok: false, error: 'x' } as never);
    render(<ToastProvider><Memory /></ToastProvider>);
  };

  it('the type filter can ask for only the memories the owner has not kept', async () => {
    mountMemoryPage();
    const filter = await screen.findByLabelText('Type filter');
    fireEvent.change(filter, { target: { value: '__not_owner' } });
    await waitFor(() => expect(mocked().getVaultEntries).toHaveBeenCalledWith(expect.objectContaining({ notFromOwner: true })));
    const query = vi.mocked(api.getVaultEntries).mock.calls.at(-1)?.[0] as { type?: string };
    expect(query).not.toHaveProperty('type');
  });

  it('choosing a type still filters by type, with no notFromOwner', async () => {
    mountMemoryPage();
    const filter = await screen.findByLabelText('Type filter');
    fireEvent.change(filter, { target: { value: 'fact' } });
    await waitFor(() => expect(mocked().getVaultEntries).toHaveBeenCalledWith(expect.objectContaining({ type: 'fact' })));
    const query = vi.mocked(api.getVaultEntries).mock.calls.at(-1)?.[0];
    expect(query).not.toHaveProperty('notFromOwner');
  });
});
