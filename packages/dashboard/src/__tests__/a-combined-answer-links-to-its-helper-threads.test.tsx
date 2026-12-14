// A LINK FROM THE MAIN AGENT'S COMBINED ANSWER TO THE HELPERS' OWN WORDS.
//
// Under an answer the main agent wrote from its helpers' work, one small
// "Helpers' own words" button opens Agent Threads at that thread. The button
// exists only when the server lists the answer's thread ids for that message;
// the list loads on mount and again after each `agent:status` idle frame (the
// turn has ended). A failed load shows no button and no crash.
//
// The harness is the one the "an answer says what it is based on" test uses:
// the api module is fully stubbed, the frame bus is fake, and the real Chat
// page loads history through the mocked getChatHistory.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactElement } from 'react';
import { emitFrame, resetFrames } from './helpers/frames';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function'
      ? vi.fn(async () => ({ ok: true, data: [] }))
      : actual[key];
  }
  stub.getToken = vi.fn(() => null);
  stub.getReach = vi.fn(async () => ({ ok: true, data: { channels: [], integrations: [] } }));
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

const AGENT = 'primary';
const stamp = () => new Date().toISOString();

// Every row carries a real conversationId: a null one would mark it as a
// background row, and the turn walk only keys on rows a human conversation shows.
const userRow = (id: string) => ({
  id, role: 'user', content: 'a request', createdAt: stamp(), conversationId: 'c1',
});
const textRow = (id: string, content: string) => ({
  id, role: 'assistant', content, createdAt: stamp(), conversationId: 'c1',
});

/** A probe inside the router: prints where the location now is (pathname + search). */
function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname + loc.search}</div>;
}

const shell = (page: ReactElement) => (
  <MemoryRouter>
    <LocationProbe />
    <AuthProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider>{page}</TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></AuthProvider>
  </MemoryRouter>
);

async function openChat(historyRows: unknown[], waitText: string) {
  vi.mocked(api).getAgent.mockImplementation((async (id: string) => ({
    ok: true, data: { id, name: id, status: 'idle', inFlight: { turn: 0, background: 0 } },
  })) as unknown as typeof api.getAgent);
  vi.mocked(api).getChatHistory.mockImplementation((async (_id: string, _l?: number, before?: string) => (
    { ok: true, data: before ? [] : historyRows }
  )) as unknown as typeof api.getChatHistory);
  const view = render(shell(<Chat />));
  await waitFor(() => expect(screen.queryByText(waitText)).not.toBeNull());
  return view;
}

const linkButton = () => screen.queryByRole('button', { name: "Helpers' own words" });
const locText = () => screen.getByTestId('loc').textContent;

const listed = (rows: Array<{ messageId: string; threadIds: string[] }>) => {
  vi.mocked(api).getAnswerThreads.mockImplementation((async () => ({ ok: true, data: rows })) as unknown as typeof api.getAnswerThreads);
};

beforeEach(() => { resetFrames(); vi.clearAllMocks(); });
afterEach(() => { vi.resetAllMocks(); });

describe('a combined answer links to its helper threads', () => {
  it('shows the link under a listed answer and follows it to the thread', async () => {
    listed([{ messageId: 'm1', threadIds: ['th-1'] }]);
    await openChat([userRow('u1'), textRow('m1', 'the combined answer')], 'the combined answer');
    await waitFor(() => expect(linkButton()).not.toBeNull());
    fireEvent.click(linkButton()!);
    expect(locText(), 'the click did not go to the thread').toBe('/interagent?thread=th-1');
  });

  it('shows no link under an answer that is not listed', async () => {
    listed([{ messageId: 'other', threadIds: ['th-9'] }]);
    await openChat([userRow('u1'), textRow('m1', 'the combined answer')], 'the combined answer');
    await waitFor(() => expect(api.getAnswerThreads).toHaveBeenCalled());
    expect(linkButton(), 'an unlisted answer got a link').toBeNull();
  });

  it('reloads the list after an idle frame and links a newly listed answer', async () => {
    listed([]);
    await openChat([userRow('u1'), textRow('m1', 'the combined answer')], 'the combined answer');
    await waitFor(() => expect(api.getAnswerThreads).toHaveBeenCalledTimes(1));
    expect(linkButton(), 'nothing is listed yet').toBeNull();
    listed([{ messageId: 'm1', threadIds: ['th-2'] }]);
    emitFrame('agent:status', { agentId: AGENT, status: 'idle' });
    await waitFor(() => expect(linkButton()).not.toBeNull());
    expect(api.getAnswerThreads, 'the idle frame did not re-ask').toHaveBeenCalledTimes(2);
    fireEvent.click(linkButton()!);
    expect(locText()).toBe('/interagent?thread=th-2');
  });

  it('shows no link and no crash when the load fails', async () => {
    vi.mocked(api).getAnswerThreads.mockImplementation((async () => ({ ok: false, error: 'nope' })) as unknown as typeof api.getAnswerThreads);
    await openChat([userRow('u1'), textRow('m1', 'the combined answer')], 'the combined answer');
    await waitFor(() => expect(api.getAnswerThreads).toHaveBeenCalled());
    expect(linkButton(), 'a failed load still offered a link').toBeNull();
    expect(screen.queryByText('the combined answer'), 'the failed load took the chat down').not.toBeNull();
  });
});
