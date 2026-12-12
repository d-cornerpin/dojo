// A GUESSED FACT SHOWS KEEP: the owner can stand behind a memory an agent noted
// on its own, and the expanded live row of `VaultEntryCard.tsx` offers Keep first.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// The permissive factory the smoke floor uses: every exported FUNCTION answers
// `{ ok: true, data: [] }`, every exported constant stays real.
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

const mocked = () => vi.mocked(api);

const ENTRY: VaultEntry = {
  id: 'entry-1',
  agentId: 'agent-1',
  agentName: 'Tracker',
  type: 'fact',
  content: 'The staging box restarts every Sunday night.',
  context: null,
  confidence: 0.9,
  isPermanent: false,
  tags: [],
  isPinned: false,
  isObsolete: false,
  supersededBy: null,
  retrievalCount: 0,
  lastRetrievedAt: null,
  sourceConversationId: null,
  source: 'agent',
  citation: null,
  createdAt: '2026-10-25T03:00:00.000Z',
  updatedAt: '2026-10-25T03:00:00.000Z',
};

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
    expect(buttonNames()).toEqual(['Keep', 'Edit', 'Pin', 'Permanent', 'Obsolete', 'Delete']);
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(mocked().updateVaultEntry).toHaveBeenCalledWith('entry-1', { keep: true }));
    await waitFor(() => expect(onUpdated).toHaveBeenCalled());
  });

  it('a memory the owner already stands behind shows no Keep', () => {
    mountOpen(mk({ source: 'owner' }));
    expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull();
  });

  it('a memory the owner wrote by hand shows no Keep', () => {
    mountOpen(mk({ agentId: 'manual', agentName: null }));
    expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull();
  });

  it('a hidden memory shows no Keep', () => {
    mountOpen(mk({ source: 'agent', isObsolete: true }));
    expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull();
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