// The sign-in window comes back with the refusal in its address: it shows on that kind's card.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const status = { accounts: [], maxPerKind: 3, lastActivity: null, todayActivity: { reads: 0, writes: 0 }, officeTools: { status: 'installed', error: null } };
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    request: vi.fn(async () => ({ ok: true, data: status })),
  });
});

import { MicrosoftWorkspaceSettings } from '../components/MicrosoftWorkspaceSettings';

afterEach(() => { window.history.replaceState({}, '', '/'); });

describe('a refused Microsoft sign-in for the owner', () => {
  it("shows under the owner's card, not the agent's", async () => {
    window.history.replaceState({}, '', '/settings?tab=microsoft&error=wrong+account&slot=user');
    render(<MicrosoftWorkspaceSettings />);
    const note = await screen.findByText('wrong account');
    const owners = screen.getByRole('button', { name: /^User's/ });
    const agents = screen.getByRole('button', { name: /^Agent's/ });
    expect(owners.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(agents.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
