// The list on the owner's mailbox decides whose mail wakes the agent, so it follows the watch switch, not the
// send switch, and its words promise no automatic answer.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const account = {
    id: 'g-user', kind: 'user', position: 1, email: 'owner@example.com', enabled: true, connected: true,
    services: {}, watchEmail: true, sendEmail: false, lastVerified: null,
  };
  return {
    ...actual,
    getSetting: vi.fn(async (key: string) => ({ ok: true, data: { key, value: null } })),
    request: vi.fn(async (path: string) => (path === '/google/status'
      ? { ok: true, data: { slots: { agent: {}, user: {} }, accounts: [account], maxPerKind: 5, gwsInstalled: true, gwsVersion: null, clientConfigured: true, todayActivity: {} } }
      : { ok: true, data: [] })),
  };
});

import { GoogleWorkspaceSettings } from '../components/GoogleWorkspaceSettings';

describe("the owner's watched mailbox with sending off", () => {
  it('shows its safe sender list', async () => {
    render(<GoogleWorkspaceSettings />);
    fireEvent.click((await screen.findAllByText('owner@example.com'))[0]);
    expect(await screen.findByText('Nobody is on the list, so only mail from you wakes your agent.')).toBeTruthy();
  });
});
