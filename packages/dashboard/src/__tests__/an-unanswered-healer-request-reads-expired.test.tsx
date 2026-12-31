// The Healer card's earlier suggestions name a request that ran out of time unanswered as such.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return {
    ...actual,
    getHealerProposals: vi.fn(async () => ({
      ok: true,
      data: [{
        id: 'p1', title: 'Restart the thing', description: 'd', proposed_fix: 'fix', severity: 'warning', category: 'other',
        status: 'expired', confidence: 80, created_at: '2026-01-01 00:00:00', resolved_at: '2026-01-15 00:00:00',
        applied_at: null, evidence_json: null, user_note: null,
      }],
    })),
    getHealerActions: vi.fn(async () => ({
      ok: true,
      data: [{
        id: 'a1', diagnostic_id: null, category: 'other', description: 'Reopened the stalled run',
        agent_id: null, action_taken: 'restart_agent', result: 'success', created_at: '2026-01-01 00:00:00',
      }],
    })),
  };
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import { HealerVitals } from '../components/HealerVitals';

describe('an unanswered Healer request', () => {
  it('reads "expired, unanswered", not resolved', async () => {
    render(<HealerVitals />);
    expect(await screen.findByText('(expired, unanswered)')).toBeTruthy();
    expect(screen.queryByText('(resolved on its own)')).toBeNull();
  });
});
