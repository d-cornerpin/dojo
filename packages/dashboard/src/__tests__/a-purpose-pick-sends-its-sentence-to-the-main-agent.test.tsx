// A PURPOSE PICK SENDS ITS SENTENCE TO THE MAIN AGENT.
//
// On the main agent's empty chat the shipped starters are a row of ready
// choices; one tap sends that starter's own words as the owner's message, and the
// main agent then makes the helper, the schedule and the procedure itself, exactly
// as if he had typed it. The row shows only on the main agent, once the Dojo has
// said who that is, only while the chat is empty, and never during a technique
// session.
//
// The harness is the one the "a numbered choice can be answered with a tap" test
// uses: the api module is fully stubbed, the frame bus is fake, and the real Chat
// page loads history through the mocked getChatHistory.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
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
import { TechniqueSessionProvider, useTechniqueSession } from '../components/TechniqueSessionProvider';
import type { TechniqueSessionApi } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';
import { ACTIVE_AGENT_STORAGE_KEY } from '../lib/active-agent-memory';
import { STARTER_ROUTINES } from '../components/StarterRoutines';

const AGENT = 'primary';
const HELPER = 'helper';

const shell = (page: ReactElement, at = '/') => (
  <MemoryRouter initialEntries={[at]}>
    <AuthProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider>{page}
      </TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></AuthProvider>
  </MemoryRouter>
);

/** Open the chat and wait until its empty state or its history is on screen. */
async function openChat(historyRows: unknown[], at = '/') {
  vi.mocked(api).getAgent.mockImplementation((async (id: string) => ({
    ok: true, data: { id, name: id, status: 'idle', inFlight: { turn: 0, background: 0 } },
  })) as unknown as typeof api.getAgent);
  vi.mocked(api).getChatHistory.mockImplementation((async (_id: string, _l?: number, before?: string) => (
    { ok: true, data: before ? [] : historyRows }
  )) as unknown as typeof api.getChatHistory);
  render(shell(<Chat />, at));
  await waitFor(() => expect(screen.queryAllByText(historyRows.length === 0 ? /^Chat with / : /a request/).length).toBeGreaterThan(0));
}

const pickButtons = () => screen.queryAllByRole('button').filter(
  (b) => b.closest('.choices') !== null,
);
const starterOf = (label: string) => STARTER_ROUTINES.find((s) => s.label === label);

/** Hold back the answer that names the main agent; the returned call gives it. */
function holdMainAgent() {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  vi.mocked(api).getSetting.mockImplementation((async (key: string) => {
    if (key === 'primary_agent_id') await held;
    return { ok: true, data: { key, value: key === 'primary_agent_id' ? AGENT : undefined } };
  }) as unknown as typeof api.getSetting);
  return () => act(async () => { release(); });
}

beforeEach(() => {
  resetFrames();
  vi.clearAllMocks();
  // The picks row hides a starter whose need is unmet, so every case here starts
  // from a world where everything is connected.
  vi.mocked(api.getReach).mockResolvedValue({
    ok: true,
    data: { channels: [{ name: 'email', configured: true }], integrations: [{ name: 'google', connected: true }] },
  });
  localStorage.removeItem(ACTIVE_AGENT_STORAGE_KEY);
});
afterEach(() => { localStorage.removeItem(ACTIVE_AGENT_STORAGE_KEY); vi.resetAllMocks(); });

describe('a purpose pick sends its sentence to the main agent', () => {
  it('the main agent\'s empty chat offers one of each shipped starter, once it is known', async () => {
    const nameMainAgent = holdMainAgent();
    await openChat([]);
    expect(pickButtons(), 'picks offered before the main agent is known').toHaveLength(0);
    await nameMainAgent();
    // The row grows its mail and calendar picks only once PurposePicks has applied
    // the reach answer; wait for one on screen before counting the row.
    await screen.findByRole('button', { name: 'Morning brief' });
    expect(pickButtons(), 'the starters are not a row of tap buttons').toHaveLength(STARTER_ROUTINES.length);
    for (const starter of STARTER_ROUTINES) {
      expect(screen.queryByRole('button', { name: starter.label }), `no "${starter.label}" pick`).not.toBeNull();
    }
  });

  it('a tap sends that starter\'s own words to the main agent', async () => {
    await openChat([]);
    const research = starterOf('Research helper');
    expect(research, 'there is no Research helper starter').toBeTruthy();
    const pick = await screen.findByRole('button', { name: 'Research helper' });
    await act(async () => { fireEvent.click(pick); });
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).toHaveBeenCalledWith(AGENT, research!.sentence, undefined, expect.any(String), undefined);
  });

  it('a scheduled starter sends its words with its time', async () => {
    await openChat([]);
    // This mail pick does not exist until the reach answer is applied; wait for it.
    const morningBrief = await screen.findByRole('button', { name: 'Morning brief' });
    await act(async () => { fireEvent.click(morningBrief); });
    expect(api.sendMessage).toHaveBeenCalledWith(
      AGENT,
      'Write my morning brief and send it to me. Set it up as a scheduled job that runs every weekday at 7:30 am.',
      undefined,
      expect.any(String),
      undefined,
    );
  });

  it('a chat that already has messages shows no picks', async () => {
    await openChat([{ id: 'u1', role: 'user', content: 'a request', createdAt: new Date().toISOString(), conversationId: 'c1' }]);
    expect(pickButtons(), 'a used chat still offers the starters').toHaveLength(0);
  });

  it('a helper agent\'s chat shows no picks', async () => {
    const nameMainAgent = holdMainAgent();
    await openChat([], `/?agent=${HELPER}`);
    expect(pickButtons(), 'picks offered before the main agent is known').toHaveLength(0);
    await nameMainAgent();
    await screen.findByText(`Chat with ${HELPER}`);
    expect(pickButtons(), 'a helper agent\'s chat offers the starters').toHaveLength(0);
  });

  it('a technique session shows no picks', async () => {
    let session: TechniqueSessionApi;
    const SessionProbe = () => { session = useTechniqueSession(); return null; };
    render(shell(<><Chat /><SessionProbe /></>));
    await waitFor(() => expect(screen.queryAllByText(/^Chat with /).length).toBeGreaterThan(0));
    act(() => session.start('new'));
    await waitFor(() => expect(session.active).toBe(true));
    await waitFor(() => expect(pickButtons()).toHaveLength(0));
  });
});
