// ── Settings → The Security tab: "Where your data can leave this Mac".
//
// The list is READ-ONLY: it answers from the server's capability registry, and the
// owner changes an exit where it is set up, never here.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';

// The permissive factory the smoke floor uses: every exported FUNCTION answers
// `{ ok: true, data: [] }`, every exported constant stays real.
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ logout: vi.fn() }) }));

import * as api from '../lib/api';
import { SecurityTab } from '../components/settings/SecurityTab';

const mocked = () => vi.mocked(api);

const TWO_EXITS = [
  { where: 'https://model.example.test', what: 'Chat text sent to your model provider' },
  { where: 'https://relay.example.test', what: 'Messages forwarded through your channel' },
];

afterEach(() => { vi.clearAllMocks(); });

describe('The Security tab lists where data can leave this Mac', () => {
  it('⚠ shows each exit: where it goes and what goes there', async () => {
    mocked().getDataExits.mockResolvedValue({ ok: true, data: TWO_EXITS } as never);
    render(<SecurityTab />);

    await screen.findByText('Where your data can leave this Mac');
    expect(screen.getByText('Read-only. Change these under Providers, Channels, Integrations, Voice, Models or Dojo.')).toBeTruthy();
    expect(screen.getByText('https://model.example.test')).toBeTruthy();
    expect(screen.getByText('Chat text sent to your model provider')).toBeTruthy();
    expect(screen.getByText('https://relay.example.test')).toBeTruthy();
    expect(screen.getByText('Messages forwarded through your channel')).toBeTruthy();
  });

  it('⚠ nothing leaving says so plainly', async () => {
    mocked().getDataExits.mockResolvedValue({ ok: true, data: [] } as never);
    render(<SecurityTab />);

    expect(await screen.findByText('Nothing leaves this Mac right now.')).toBeTruthy();
  });

  it('⚠ never says nothing leaves before the list has loaded', async () => {
    mocked().getDataExits.mockReturnValue(new Promise(() => undefined) as never);
    render(<SecurityTab />);

    await screen.findByText('Where your data can leave this Mac');
    expect(screen.queryByText('Nothing leaves this Mac right now.')).toBeNull();
  });

  it('⚠ a refused read says the list could not be loaded, not that nothing leaves', async () => {
    mocked().getDataExits.mockResolvedValue({ ok: false, error: 'Server error' } as never);
    render(<SecurityTab />);

    expect(await screen.findByText(/Could not load the list: Server error/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText('Nothing leaves this Mac right now.')).toBeNull();
  });
});
