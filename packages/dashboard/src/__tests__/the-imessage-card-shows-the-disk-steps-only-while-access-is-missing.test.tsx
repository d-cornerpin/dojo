// The Full Disk Access steps on the iMessage card are for a Mac that still needs them.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { FULL_DISK_ACCESS_PANE } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { IMBridgeSettings } from '../components/settings/IMBridgeSettings';

const mocked = () => vi.mocked(api);
afterEach(() => { vi.clearAllMocks(); });

const openCard = async (fullDisk: string) => {
  mocked().request.mockResolvedValue({ ok: true, data: { serverExecPath: '/x/bin/node', full_disk: fullDisk } } as never);
  mocked().getSetting.mockImplementation((async (key: string) => (
    { ok: true, data: { value: key === 'imessage_enabled' ? 'true' : '' } }
  )) as never);
  const { container } = render(<IMBridgeSettings />);
  await screen.findByText('Approved senders');
  await waitFor(() => expect(mocked().request).toHaveBeenCalled());
  return container;
};

describe('the iMessage card and Full Disk Access', () => {
  it('shows the steps while the Dojo cannot read Messages', async () => {
    const card = await openCard('denied');
    await waitFor(() => expect(card.textContent).toContain(FULL_DISK_ACCESS_PANE));
  });

  it('shows no steps once it can', async () => {
    const card = await openCard('granted');
    expect(card.textContent).not.toContain(FULL_DISK_ACCESS_PANE);
  });
});
