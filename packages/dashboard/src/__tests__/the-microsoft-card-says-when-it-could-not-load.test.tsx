// The Microsoft card says in plain words that it could not load, never "Loading..." for good, and Retry recovers.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const status = vi.hoisted(() => ({ answer: { ok: false, error: 'box down' } as { ok: boolean; error?: string; data?: unknown } }));

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function' ? vi.fn(async () => ({ ok: true, data: [] })) : actual[key];
  }
  stub.request = vi.fn(async (path: string) => (path.startsWith('/microsoft/status') ? status.answer : { ok: false, error: 'offline' }));
  return stub;
});

import { MicrosoftWorkspaceSettings } from '../components/MicrosoftWorkspaceSettings';

describe('the Microsoft card when its load fails', () => {
  it('says it could not load, offers Retry, and Retry shows the accounts', async () => {
    render(<MicrosoftWorkspaceSettings />);
    await screen.findByText('Could not load your Microsoft accounts: box down');
    expect(screen.queryByText('Loading...')).toBeNull();
    status.answer = { ok: true, data: { clientId: 'x', accounts: [], maxPerKind: 5, lastActivity: null, todayActivity: { reads: 0, writes: 0 }, officeTools: { status: 'not_installed', error: null } } };
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText("Agent's Microsoft Accounts")).toBeTruthy();
  });
});
