// The Vault page's "Recently hidden" tab asks for the memories hidden in the last 14 days
// (one page wide), says so when the answer is empty, and the Entries tab is untouched.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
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
import type { VaultEntry } from '../lib/api';
import { Memory } from '../pages/Memory';
import { VaultEntryCard } from '../components/VaultEntryCard';

const mocked = () => vi.mocked(api);

beforeEach(() => {
  resetFrames();
  mocked().getAgents.mockResolvedValue({ ok: true, data: [] } as never);
  mocked().getSetting.mockResolvedValue({ ok: false, error: 'x' } as never);
  mocked().getVaultStats.mockResolvedValue({ ok: false, error: 'x' } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('a hidden memory shows bring back', () => {
  it('the "Recently hidden" tab asks for the hidden memories, one page wide', async () => {
    render(<Memory />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Recently hidden' }));
    await waitFor(() => expect(mocked().getVaultEntries).toHaveBeenLastCalledWith(
      expect.objectContaining({ hidden: true, limit: 100 }),
    ));
  });

  it('the Recently hidden tab ignores the Entries type filter', async () => {
    render(<Memory />);
    fireEvent.change(await screen.findByLabelText('Type filter'), { target: { value: 'event' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Recently hidden' }));
    await waitFor(() => expect(mocked().getVaultEntries).toHaveBeenLastCalledWith({ hidden: true, limit: 100 }));
  });

  it('says nothing was hidden when the hidden answer is empty', async () => {
    mocked().getVaultEntries.mockResolvedValue({ ok: true, data: [] } as never);
    render(<Memory />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Recently hidden' }));
    expect(await screen.findByText('Nothing was hidden in the last 14 days.')).toBeTruthy();
  });

  it('the Entries tab still asks without hidden: true', async () => {
    render(<Memory />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Recently hidden' }));
    await waitFor(() => expect(mocked().getVaultEntries).toHaveBeenLastCalledWith(
      expect.objectContaining({ hidden: true }),
    ));
    fireEvent.click(screen.getByRole('tab', { name: 'Entries' }));
    await waitFor(() => expect(mocked().getVaultEntries).toHaveBeenLastCalledWith(
      expect.objectContaining({ hidden: false }),
    ));
  });
});

// The card for a hidden memory: it offers Bring back and Delete only, says how
// it went hidden in its meta row, and a live card keeps its full action row.
const ENTRY: VaultEntry = {
  id: 'entry-1',
  agentId: 'agent-1',
  agentName: 'Tracker',
  type: 'fact',
  content: 'The staging box restarts every Sunday night.',
  context: null,
  confidence: 0.9,
  isPermanent: false,
  tags: ['staging'],
  isPinned: false,
  isObsolete: false,
  supersededBy: null,
  retrievalCount: 0,
  lastRetrievedAt: null,
  sourceConversationId: null,
  source: 'chat',
  citation: null,
  createdAt: '2026-10-25T03:00:00.000Z',
  updatedAt: '2026-10-25T03:00:00.000Z',
};

const mountCardOpen = (entry: VaultEntry, onUpdated = vi.fn()) => {
  render(<VaultEntryCard entry={entry} onUpdated={onUpdated} onDeleted={vi.fn()} />);
  fireEvent.click(screen.getByText(entry.content));
};

describe('a hidden memory card offers bring back', () => {
  beforeEach(() => {
    mocked().restoreVaultEntry.mockResolvedValue({ ok: true, data: null } as never);
  });

  it('a hidden card shows only Bring back and Delete, and pressing Bring back restores it', async () => {
    const onUpdated = vi.fn();
    mountCardOpen({ ...ENTRY, isObsolete: true }, onUpdated);
    expect(await screen.findByRole('button', { name: 'Bring back' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
    for (const name of ['Edit', 'Pin', 'Permanent', 'Obsolete']) {
      expect(screen.queryByRole('button', { name }), `no ${name} on a hidden card`).toBeNull();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
    await waitFor(() => expect(mocked().restoreVaultEntry).toHaveBeenCalledWith('entry-1'));
    await waitFor(() => expect(onUpdated).toHaveBeenCalled());
  });

  it('a hidden card says it was hidden, or that a newer memory replaced it', () => {
    mountCardOpen({ ...ENTRY, isObsolete: true });
    expect(screen.getByText(/^hidden /)).toBeTruthy();
    cleanup();
    mountCardOpen({ ...ENTRY, isObsolete: true, supersededBy: 'entry-2' });
    expect(screen.getByText('replaced by a newer memory')).toBeTruthy();
  });

  it('a live card still shows Edit, Pin, Permanent, Obsolete and Delete', () => {
    mountCardOpen(ENTRY);
    for (const name of ['Edit', 'Pin', 'Permanent', 'Obsolete', 'Delete']) {
      expect(screen.getByRole('button', { name }), `a live card keeps ${name}`).toBeTruthy();
    }
    expect(screen.queryByRole('button', { name: 'Bring back' })).toBeNull();
  });
});