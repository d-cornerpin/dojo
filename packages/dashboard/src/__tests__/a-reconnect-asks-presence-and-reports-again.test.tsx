// What changed while the page slept is asked for again when the connection is back: in the Dojo or out,
// and the reports that wait for him.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { setReconnectCount } from './helpers/frames';

let status = 'in_dojo';
const listOpenReports = vi.hoisted(() => vi.fn(async () => ({ ok: true, data: [] })));
vi.mock('../lib/api', async () => ({
  ...await vi.importActual<Record<string, unknown>>('../lib/api'),
  request: vi.fn(async () => ({ ok: true, data: { status, imessageConfigured: false } })),
  listOpenReports,
  getGithubStatus: vi.fn(async () => ({ ok: false, error: 'none' })),
}));
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});

import { ToastProvider } from '../hooks/useToast';
import { PresenceProvider, usePresence } from '../components/PresenceProvider';
import { ReportPreviewCard } from '../components/ReportPreviewCard';

const Probe = () => <div>status:{usePresence().presence?.status}</div>;
const page = () => <ToastProvider><PresenceProvider><Probe /><ReportPreviewCard /></PresenceProvider></ToastProvider>;

describe('after a reconnect', () => {
  it('presence and the waiting reports are asked for again', async () => {
    const view = render(page());
    await screen.findByText('status:in_dojo');
    expect(listOpenReports).toHaveBeenCalledTimes(1);

    status = 'away';
    setReconnectCount(1);
    view.rerender(page());
    await screen.findByText('status:away');
    await waitFor(() => expect(listOpenReports).toHaveBeenCalledTimes(2));
  });
});
