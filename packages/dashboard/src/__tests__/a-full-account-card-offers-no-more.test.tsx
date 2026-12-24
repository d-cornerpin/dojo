// The server caps an account card by its rows, so a disconnected row counts: the full card offers no "Add account".
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const account = { id: 'acc-1', kind: 'agent', position: 1, email: 'agent@example.test', connected: false, services: {}, watchEmail: false, sendEmail: false, lastVerified: null };
  const status = { slots: { agent: {}, user: {} }, accounts: [account], maxPerKind: 1, lastActivity: null, todayActivity: { reads: 0, writes: 0 }, officeTools: { status: 'installed', error: null } };
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    request: vi.fn(async () => ({ ok: true, data: status })),
  });
});

import { GoogleWorkspaceSettings } from '../components/GoogleWorkspaceSettings';
import { MicrosoftWorkspaceSettings } from '../components/MicrosoftWorkspaceSettings';

beforeEach(() => { window.localStorage.clear(); });

describe.each([['Google', GoogleWorkspaceSettings], ['Microsoft', MicrosoftWorkspaceSettings]] as const)('the full %s card', (_name, Card) => {
  it('says the maximum is reached, with the button disabled', async () => {
    render(<Card />);
    const add = await screen.findByRole('button', { name: 'Maximum 1 reached' });
    expect((add as HTMLButtonElement).disabled).toBe(true);
  });
});
