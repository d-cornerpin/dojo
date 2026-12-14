// A reload of the vault list must not unmount the cards on screen: the owner's
// open editor and the words typed in it survive a Refresh, because the loading
// line only shows while no cards are up yet.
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
import type { VaultEntry } from '../lib/api';
import { Memory } from '../pages/Memory';

const mocked = () => vi.mocked(api);

const entry = (id: string): VaultEntry => ({
  id,
  agentId: 'agent-1',
  agentName: 'Tracker',
  type: 'fact',
  content: `The box restarts for ${id}.`,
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
  source: 'chat',
  citation: null,
  createdAt: '2026-12-01T03:00:00.000Z',
  updatedAt: '2026-12-01T03:00:00.000Z',
});
const ENTRIES = [entry('one'), entry('two')];

// The page holds two textboxes (the search field and the card's editor); the
// editor is the textarea.
const editorBox = (): HTMLTextAreaElement =>
  screen.getAllByRole('textbox').find((el) => el.tagName === 'TEXTAREA') as HTMLTextAreaElement;

beforeEach(() => {
  resetFrames();
  mocked().getAgents.mockResolvedValue({ ok: true, data: [] } as never);
  mocked().getSetting.mockResolvedValue({ ok: false, error: 'x' } as never);
  mocked().getVaultStats.mockResolvedValue({ ok: false, error: 'x' } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('a vault reload keeps the words being typed', () => {
  it('the typed words survive a Refresh pressed while the editor is open', async () => {
    mocked().getVaultEntries.mockResolvedValue({ ok: true, data: ENTRIES } as never);
    render(<Memory />);

    // Wait for the first answer, then open the first card and its editor.
    await screen.findByText(ENTRIES[0].content);
    fireEvent.click(screen.getByText(ENTRIES[0].content));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const words = 'words the owner is still writing';
    fireEvent.change(editorBox(), { target: { value: words } });

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => expect(mocked().getVaultEntries).toHaveBeenCalledTimes(2));
    expect(editorBox()).toBeTruthy();
    expect(editorBox().value).toBe(words);
  });
});
