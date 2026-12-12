// THE OWNER CAN CHANGE A MEMORY'S WORDS — the vault card only offered Pin,
// Permanent, Obsolete and Delete, so a wrong memory could be hidden or deleted
// but never corrected, even though `PUT /vault/entries/:id` accepts new words.
// This file drives the Edit box on the expanded card: Save stores, a refused
// Save says why and keeps the draft, Cancel leaves the words as they were.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// The permissive factory the smoke floor uses — every exported FUNCTION answers
// `{ ok: true, data: [] }`, every exported constant stays real — so the card
// mounts on its own terms and the doors this file is about are the only overrides.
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

// Mount the card in the real toast surface and press its body open, which is
// the only way to reach the Edit/... action row.
const mountOpen = (onUpdated = vi.fn(), onDeleted = vi.fn()) => {
  render(
    <ToastProvider>
      <VaultEntryCard entry={ENTRY} onUpdated={onUpdated} onDeleted={onDeleted} />
      <Dojo3Notifications />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByText(ENTRY.content));
  return { onUpdated, onDeleted };
};

const openEditor = () => fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
const typeWords = (words: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value: words } });

beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('the owner can change a memory\'s words', () => {
  it('Save sends the new words, tells the parent once, and the box closes', async () => {
    const { onUpdated } = mountOpen();
    openEditor();
    typeWords('The staging box restarts every night but one.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocked().updateVaultEntry).toHaveBeenCalledWith('entry-1', { content: 'The staging box restarts every night but one.' }));
    expect(onUpdated).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  });

  it('a refused Save shows the server\'s words, keeps the typed words and does not tell the parent', async () => {
    mocked().updateVaultEntry.mockResolvedValue({ ok: false, error: 'too long' } as never);
    const { onUpdated } = mountOpen();
    openEditor();
    typeWords('far too many words to keep');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('too long');
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('far too many words to keep');
    expect(onUpdated).not.toHaveBeenCalled();
  });

  it('Cancel leaves the old words and never calls the api', async () => {
    const { onUpdated } = mountOpen();
    openEditor();
    typeWords('words that are thrown away');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText(ENTRY.content)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(mocked().updateVaultEntry).not.toHaveBeenCalled();
    expect(onUpdated).not.toHaveBeenCalled();
  });

  it('Save is disabled for empty text and for text equal to the entry\'s words', () => {
    mountOpen();
    openEditor();
    typeWords('');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    typeWords(ENTRY.content);
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    typeWords('different words');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('typing in the box does not collapse the card', () => {
    mountOpen();
    openEditor();
    typeWords('still open');
    expect(screen.getByRole('textbox')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pin' })).toBeTruthy();
    expect(screen.queryByText(ENTRY.content)).toBeNull();
  });
});