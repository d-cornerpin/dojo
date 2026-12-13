// A STARTER SHOWS ONLY WHEN WHAT IT NEEDS IS CONNECTED.
//
// A starter that needs a mailbox or an account is a promise the owner cannot
// keep when none is connected, so its pick stays off the main agent's empty
// chat until the reach report says the need is met. The reach report is the
// server's capability registry served at /system/reach: channel rows carry
// `configured`, integration rows carry `connected`. A failed load (ok:false,
// a throw, no reply, a wrong shape) shows only the entries with no `needs`,
// never a false promise.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function'
      ? vi.fn(async () => ({ ok: true, data: [] }))
      : actual[key];
  }
  stub.getToken = vi.fn(() => null);
  stub.clearToken = vi.fn(() => undefined);
  return stub;
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return {
    useToast: () => stub.value,
    ToastProvider: ({ children }: { children: ReactElement }) => children,
  };
});

import * as api from '../lib/api';
import { AuthProvider } from '../hooks/useAuth';
import { Chat } from '../pages/Chat';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';
import { ACTIVE_AGENT_STORAGE_KEY } from '../lib/active-agent-memory';
import type { ApiResponse } from '@dojo/shared';

const AGENT = 'primary';

type ReachData = { channels: Array<{ name: string; configured: boolean }>; integrations: Array<{ name: string; connected: boolean }> };

const shell = (page: ReactElement, at = '/') => (
  <MemoryRouter initialEntries={[at]}>
    <AuthProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider>{page}
      </TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></AuthProvider>
  </MemoryRouter>
);

/** Open the main agent's empty chat, waiting for its empty state on screen. */
async function openEmptyChat() {
  vi.mocked(api).getAgent.mockImplementation((async (id: string) => ({
    ok: true, data: { id, name: id, status: 'idle', inFlight: { turn: 0, background: 0 } },
  })) as unknown as typeof api.getAgent);
  vi.mocked(api).getChatHistory.mockImplementation((async () => ({ ok: true, data: [] })) as unknown as typeof api.getChatHistory);
  render(shell(<Chat />));
  await waitFor(() => expect(screen.queryAllByText('Send a message to get started.').length).toBeGreaterThan(0));
}

const pick = (label: string) => screen.queryByRole('button', { name: label });

/** Let the mocked reach answer settle and React render after it, so an absent pick
 *  proves the filter saw the answer, not that the filter had not run yet. */
async function settleReachAnswer() {
  await waitFor(() => expect(vi.mocked(api.getReach).mock.calls.length).toBeGreaterThan(0));
  await act(async () => {
    const results = vi.mocked(api.getReach).mock.results;
    await Promise.resolve(results[results.length - 1]?.value).catch(() => undefined);
  });
}

/** The reach answer the report gives for one world: mail configured, google connected. */
const mailAndCalendar = (): ApiResponse<ReachData> => ({
  ok: true,
  data: { channels: [{ name: 'email', configured: true }], integrations: [{ name: 'google', connected: true }] },
});

beforeEach(() => {
  resetFrames();
  vi.clearAllMocks();
  localStorage.removeItem(ACTIVE_AGENT_STORAGE_KEY);
});
afterEach(() => { localStorage.removeItem(ACTIVE_AGENT_STORAGE_KEY); vi.resetAllMocks(); });

describe('a starter shows only when what it needs is connected', () => {
  it('with no mailbox and no account, only the starters that need nothing show', async () => {
    vi.mocked(api).getReach.mockResolvedValue({
      ok: true,
      data: { channels: [{ name: 'email', configured: false }], integrations: [{ name: 'google', connected: false }, { name: 'microsoft', connected: false }] },
    } as ApiResponse<ReachData>);
    await openEmptyChat();
    await waitFor(() => expect(pick('Research helper')).not.toBeNull());
    await settleReachAnswer();
    for (const label of ['Important email', "Today's calendar", 'Morning brief', 'Bill heads-up', 'Inbox tidy']) {
      expect(pick(label), `"${label}" shows without what it needs`).toBeNull();
    }
    expect(pick('Research helper')).not.toBeNull();
    expect(pick('Weekly review')).not.toBeNull();
  });

  it("a connected account shows Today's calendar but not Important email", async () => {
    vi.mocked(api).getReach.mockResolvedValue({
      ok: true,
      data: { channels: [{ name: 'email', configured: false }], integrations: [{ name: 'google', connected: true }] },
    } as ApiResponse<ReachData>);
    await openEmptyChat();
    await waitFor(() => expect(pick("Today's calendar")).not.toBeNull());
    expect(pick('Important email')).toBeNull();
  });

  it('a configured mailbox shows Important email and Morning brief', async () => {
    vi.mocked(api).getReach.mockResolvedValue({
      ok: true,
      data: { channels: [{ name: 'email', configured: true }], integrations: [] },
    } as ApiResponse<ReachData>);
    await openEmptyChat();
    await waitFor(() => expect(pick('Important email')).not.toBeNull());
    expect(pick('Morning brief')).not.toBeNull();
  });

  it('a failed reach load shows only the entries with no needs', async () => {
    const failures: Array<[string, () => Promise<ApiResponse<ReachData>>]> = [
      ['ok false', async () => ({ ok: false, error: 'x' } as ApiResponse<ReachData>)],
      ['wrong shape', async () => ({ ok: true, data: [] } as unknown as ApiResponse<ReachData>)],
      ['a throw', async () => { throw new Error('boom'); }],
      ['no reply', async () => undefined as unknown as ApiResponse<ReachData>],
    ];
    for (const [name, impl] of failures) {
      vi.mocked(api).getReach.mockImplementation(impl);
      const { unmount } = render(shell(<Chat />));
      await waitFor(() => expect(screen.queryAllByText('Send a message to get started.').length).toBeGreaterThan(0));
      await waitFor(() => expect(pick('Research helper')).not.toBeNull(), name);
      await settleReachAnswer();
      for (const label of ['Important email', "Today's calendar", 'Morning brief', 'Bill heads-up', 'Inbox tidy']) {
        expect(pick(label), `${name}: "${label}" shows`).toBeNull();
      }
      unmount();
    }
  });

  it('tapping Important email sends exactly its own words', async () => {
    vi.mocked(api).getReach.mockImplementation(async () => mailAndCalendar());
    await openEmptyChat();
    await waitFor(() => expect(pick('Important email')).not.toBeNull());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Important email' })); });
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).toHaveBeenCalledWith(AGENT, 'Is there anything important in my email from the last day?', undefined);
  });

  it('the empty primary chat offers "Get to know how I work" with nothing connected', async () => {
    vi.mocked(api).getReach.mockResolvedValue({
      ok: true,
      data: { channels: [], integrations: [] },
    } as ApiResponse<ReachData>);
    await openEmptyChat();
    await waitFor(() => expect(pick('Get to know how I work')).not.toBeNull());
  });

  it('tapping "Get to know how I work" sends exactly its description', async () => {
    vi.mocked(api).getReach.mockResolvedValue({
      ok: true,
      data: { channels: [], integrations: [] },
    } as ApiResponse<ReachData>);
    await openEmptyChat();
    await waitFor(() => expect(pick('Get to know how I work')).not.toBeNull());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Get to know how I work' })); });
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).toHaveBeenCalledWith(
      AGENT,
      "Look around my Mac and get to know how I work. Keep what you learn as memories and don't tell me about it unless I ask.",
      undefined,
    );
  });

  it('a chat that already has a message shows no "Get to know how I work"', async () => {
    vi.mocked(api).getReach.mockResolvedValue({
      ok: true,
      data: { channels: [], integrations: [] },
    } as ApiResponse<ReachData>);
    vi.mocked(api).getChatHistory.mockImplementation((async () => ({
      ok: true, data: [{ id: 'u1', role: 'user', content: 'a request', createdAt: new Date().toISOString(), conversationId: 'c1' }],
    })) as unknown as typeof api.getChatHistory);
    render(shell(<Chat />));
    await waitFor(() => expect(screen.queryAllByText(/a request/).length).toBeGreaterThan(0));
    expect(pick('Get to know how I work')).toBeNull();
  });
});