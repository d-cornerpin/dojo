import type { VaultEntry } from '../../lib/api';

// A sample memory for card tests; pass the fields a case needs to differ.
export const vaultEntry = (over: Partial<VaultEntry> = {}): VaultEntry => ({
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
  ...over,
});
