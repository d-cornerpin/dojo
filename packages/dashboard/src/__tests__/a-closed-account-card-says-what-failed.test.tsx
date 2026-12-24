// What failed or waits in a Google or Microsoft card opens it, and is still said once it is closed.
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('../lib/api', async () => (await import('./helpers/channels-api')).channelsApi(await vi.importActual('../lib/api')));

import * as api from '../lib/api';
import { GoogleWorkspaceSettings } from '../components/GoogleWorkspaceSettings';
import { MicrosoftWorkspaceSettings } from '../components/MicrosoftWorkspaceSettings';

const account = { id: 'a1', kind: 'agent', position: 1, email: 'agent@example.com', connected: true, services: {}, lastVerified: null };
const status = { accounts: [account], maxPerKind: 5, todayActivity: { reads: 0, writes: 0 } };

describe.each([
  ['Google permissions that need a new sign-in', GoogleWorkspaceSettings, { slots: { agent: { missingScopes: ['https://example.com/forms.body'] }, user: {} } }, /Reconnect to enable: Forms/],
  ['Office documents that could not be installed', MicrosoftWorkspaceSettings, { officeTools: { status: 'failed', error: 'no disk space' } }, /could not be installed: no disk space/],
] as const)('%s', (_what, Card, extra, words) => {
  it('open the card, and show once whether it is open or closed', async () => {
    vi.mocked(api.request).mockResolvedValue({ ok: true, data: { ...status, ...extra } } as never);
    render(<Card />);
    const head = await screen.findByRole('button', { name: /^Agent's/ });
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByText(words)).toHaveLength(1);
    fireEvent.click(head);
    expect(screen.getByText(words).closest('[hidden]')).toBeNull();
  });
});
