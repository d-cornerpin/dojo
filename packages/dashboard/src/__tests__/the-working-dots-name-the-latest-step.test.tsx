// While the agent works between messages, the three working dots carry a short
// plain line naming the latest tool ("Latest step: searched the web"). Before
// the first tool frame there is no word at all, never "Thinking".

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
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
import { ActiveAgentProvider, useActiveAgent } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';

/** The agent the ActiveAgentProvider defaults to with no selection and no list. */
const AGENT = 'primary';
/** The agent the go-to-b button switches to. */
const B = 'agent-two';

/** A hand on the provider's own selector: the same call the Agents panel makes. */
function SwitchTo() {
  const { selectAgent } = useActiveAgent();
  return (
    <>
      <button onClick={() => selectAgent({ id: B, name: 'Second agent' })}>go-to-b</button>
      <button onClick={() => selectAgent(null)}>go-to-a</button>
    </>
  );
}

/** App.tsx's own nesting, as `every-major-page-mounts.test.tsx` spells it. */
const shell = (page: ReactElement) => (
  <MemoryRouter>
    <AuthProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider>{page}<SwitchTo /></TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></AuthProvider>
  </MemoryRouter>
);

/** Arrive at the chat: `GET /agents/:id` answers per agent, A working and B idle. */
async function arrive() {
  vi.mocked(api).getAgent.mockImplementation((async (id: string) => ({
    ok: true, data: { id, name: id, status: id === AGENT ? 'working' : 'idle', inFlight: { turn: 0, background: 0 } },
  })) as unknown as typeof api.getAgent);
  render(shell(<Chat />));
  // The composer mounts with the stage; the arrival read resolves a tick later.
  await waitFor(() => expect(api.getAgent).toHaveBeenCalled());
}

const status = (s: string) => act(() => {
  emitFrame('agent:status', { agentId: AGENT, status: s, userFacing: true });
});

const dots = () => document.querySelectorAll('.thinking-dot');
const bubbleText = () => dots()[0]?.closest('.bubble-assistant')?.textContent ?? '';
const switchToB = () => act(() => { fireEvent.click(screen.getByText('go-to-b')); });

beforeEach(() => { resetFrames(); });
afterEach(() => { vi.resetAllMocks(); });

describe('the working dots name the latest step', () => {
  it('a tool frame from the agent puts its label beside the dots', async () => {
    await arrive();
    status('working');
    await waitFor(() => expect(dots().length).toBe(3));

    act(() => {
      emitFrame('chat:tool_call', { agentId: AGENT, tool: 'web_search', args: {} });
    });

    await waitFor(() => expect(screen.queryByText('Latest step: searched the web')).not.toBeNull());
  });

  it('CONTROL: before any tool frame the dots show and no word like "Thinking" appears', async () => {
    await arrive();
    status('working');
    await waitFor(() => expect(dots().length).toBe(3));

    await new Promise((r) => setTimeout(r, 50));
    expect(bubbleText(), 'the bubble carried a word before the first tool').not.toMatch(/thinking/i);
  });

  it('a bookkeeping tool frame leaves the dots alone and names nothing', async () => {
    await arrive();
    status('working');
    await waitFor(() => expect(dots().length).toBe(3));

    act(() => {
      emitFrame('chat:tool_call', { agentId: AGENT, tool: 'list_agents', args: {} });
    });

    expect(dots().length).toBe(3);
    expect(screen.queryByText(/Latest step/), 'the bookkeeping frame added a line').toBeNull();
  });

  it('an idle status frame removes the line', async () => {
    await arrive();
    status('working');
    await waitFor(() => expect(dots().length).toBe(3));

    act(() => {
      emitFrame('chat:tool_call', { agentId: AGENT, tool: 'web_search', args: {} });
    });
    await waitFor(() => expect(screen.queryByText('Latest step: searched the web')).not.toBeNull());

    status('idle');
    expect(screen.queryByText(/Latest step/), 'the idle frame left the line').toBeNull();
  });

  it('switching the active agent does not carry the line over', async () => {
    await arrive();
    await waitFor(() => expect(dots().length).toBe(3));

    act(() => {
      emitFrame('chat:tool_call', { agentId: AGENT, tool: 'web_search', args: {} });
    });
    await waitFor(() => expect(screen.queryByText('Latest step: searched the web')).not.toBeNull());

    switchToB();
    await waitFor(() => expect(api.getAgent).toHaveBeenCalledWith(B));
    act(() => {
      emitFrame('agent:status', { agentId: B, status: 'working', kind: 'user', userFacing: true });
    });

    await waitFor(() => expect(dots().length).toBe(3));
    expect(screen.queryByText(/Latest step/), "the last agent's line rode over").toBeNull();
  });

  it('a tool frame for another agent shows nothing', async () => {
    await arrive();
    status('working');
    await waitFor(() => expect(dots().length).toBe(3));

    act(() => {
      emitFrame('chat:tool_call', { agentId: 'other-agent', tool: 'web_search', args: {} });
    });

    expect(screen.queryByText(/Latest step/), "another agent's step showed").toBeNull();
  });
});