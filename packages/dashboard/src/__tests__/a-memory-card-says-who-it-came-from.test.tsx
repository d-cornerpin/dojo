// EACH MEMORY CARD SAYS PLAINLY WHO IT CAME FROM — the meta row in
// `VaultEntryCard.tsx` showed a raw agent name (or the word "system") beside a
// raw source word like "agent". The owner reads a sentence instead: "From you",
// "You wrote this", "<name> noted this after reading something from outside",
// "Shared by <name> with its group" or "Noted by <name>".

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

// The permissive factory the smoke floor uses, so the card mounts on its own
// terms and this file is about the label, not the API.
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

import type { VaultEntry } from '../lib/api';
import { VaultEntryCard } from '../components/VaultEntryCard';
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
import { ToastProvider } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';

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

const mount = (entry: VaultEntry) =>
  render(
    <ToastProvider>
      <VaultEntryCard entry={entry} onUpdated={vi.fn()} onDeleted={vi.fn()} />
      <Dojo3Notifications />
    </ToastProvider>,
  );

afterEach(cleanup);

describe('a memory card says plainly who it came from', () => {
  it('the owner\'s own saved memory reads "From you"', () => {
    mount(mk({ source: 'owner' }));
    expect(screen.getByText('From you')).toBeTruthy();
  });

  it('the owner\'s hand-written memory reads "You wrote this"', () => {
    mount(mk({ agentId: 'manual', agentName: null }));
    expect(screen.getByText('You wrote this')).toBeTruthy();
  });

  it('a memory saved after reading outside reads "<name> noted this after reading something from outside"', () => {
    mount(mk({ source: 'outside' }));
    expect(screen.getByText('Tracker noted this after reading something from outside')).toBeTruthy();
  });

  it('a squad share reads "Shared by <name> with its group"', () => {
    mount(mk({ source: 'squad_share' }));
    expect(screen.getByText('Shared by Tracker with its group')).toBeTruthy();
  });

  it('an agent\'s own save reads "Noted by <name>"', () => {
    mount(mk({ source: 'agent' }));
    expect(screen.getByText('Noted by Tracker')).toBeTruthy();
  });

  it('an old extraction row reads "Noted by Tracker"', () => {
    mount(mk({ source: 'extraction' }));
    expect(screen.getByText('Noted by Tracker')).toBeTruthy();
  });

  it('no card shows the word "system" or a raw source value', () => {
    const entries = [
      mk({ source: 'owner' }),
      mk({ agentId: 'manual', agentName: null }),
      mk({ source: 'outside' }),
      mk({ source: 'squad_share' }),
      mk({ source: 'agent' }),
      mk({ source: 'extraction' }),
      mk({ agentName: null, source: 'agent' }),
    ];
    for (const entry of entries) mount(entry);
    for (const raw of ['system', 'agent', 'extraction', 'owner', 'outside', 'squad_share']) {
      expect(screen.queryAllByText(raw), `the raw word "${raw}" still shows`).toHaveLength(0);
    }
  });
});