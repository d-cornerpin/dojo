// A message the owner sends while the agent is busy sits behind the running turn. The chat
// offers to take it back while the agent has not started on it; after that the bubble stays
// and is marked, because nothing is ever deleted from the conversation.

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
  (globalThis as { __toastStub?: typeof stub }).__toastStub = stub;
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
const SENT = 'm-sent';

const shell = (page: ReactElement) => (
  <MemoryRouter>
    <AuthProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider>{page}</TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></AuthProvider>
  </MemoryRouter>
);

const toasts = () => (globalThis as unknown as { __toastStub: { calls: Array<{ level: string; message: string }> } }).__toastStub.calls;
const box = () => screen.getByPlaceholderText('Message the Dojo') as HTMLTextAreaElement;
const takeBack = () => screen.queryByRole('button', { name: 'Waiting · Take back' });
const mark = () => screen.queryByText('Called off');

/** The server's echo of an accepted send: the optimistic bubble takes the stored id. */
const echo = (text: string) => act(async () => {
  emitFrame('chat:message', {
    agentId: AGENT,
    message: { id: SENT, role: 'user', content: text, createdAt: new Date().toISOString(), attachments: null, conversationId: null },
  });
});

const typeAndSend = async (text: string) => {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.keyDown(box(), { key: 'Enter' });
};

beforeEach(() => {
  resetFrames();
  toasts().length = 0;
  vi.mocked(api).getCanvas.mockResolvedValue({ ok: true, data: null } as never);
  vi.mocked(api).getAgent.mockResolvedValue({
    ok: true, data: { id: AGENT, name: 'Agent', status: 'idle', inFlight: { turn: 0, background: 0 } },
  } as unknown as Awaited<ReturnType<typeof api.getAgent>>);
  vi.mocked(api).getChatHistory.mockResolvedValue({ ok: true, data: [] } as never);
  vi.mocked(api).sendMessage.mockResolvedValue({ ok: true, data: { messageId: SENT } } as never);
  vi.mocked(api).takeBackMessage.mockResolvedValue({ ok: true, data: { messageId: SENT } } as never);
});
afterEach(() => { vi.resetAllMocks(); });

describe('a message sent while the agent works', () => {
  it('can be taken back before the agent starts on it, and the bubble keeps its mark', async () => {
    render(shell(<Chat />));
    await screen.findByPlaceholderText('Message the Dojo');
    await act(async () => { emitFrame('agent:status', { agentId: AGENT, status: 'working' }); });
    await typeAndSend('one more thing');
    await echo('one more thing');
    await waitFor(() => expect(takeBack()).not.toBeNull());
    fireEvent.click(takeBack()!);
    await waitFor(() => expect(api.takeBackMessage).toHaveBeenCalledWith(AGENT, SENT));
    await waitFor(() => expect(mark()).not.toBeNull());
    expect(takeBack()).toBeNull();
  });

  it('an idle frame takes the control away: the agent got to it', async () => {
    render(shell(<Chat />));
    await screen.findByPlaceholderText('Message the Dojo');
    await act(async () => { emitFrame('agent:status', { agentId: AGENT, status: 'working' }); });
    await typeAndSend('one more thing');
    await echo('one more thing');
    await waitFor(() => expect(takeBack()).not.toBeNull());
    await act(async () => { emitFrame('agent:status', { agentId: AGENT, status: 'idle' }); });
    await waitFor(() => expect(takeBack()).toBeNull());
  });

  it('a terminated frame takes the control away: the agent will not act on it', async () => {
    render(shell(<Chat />));
    await screen.findByPlaceholderText('Message the Dojo');
    await act(async () => { emitFrame('agent:status', { agentId: AGENT, status: 'working' }); });
    await typeAndSend('one more thing');
    await echo('one more thing');
    await waitFor(() => expect(takeBack()).not.toBeNull());
    await act(async () => { emitFrame('agent:terminated', { agentId: AGENT, reason: 'ended' }); });
    await waitFor(() => expect(takeBack()).toBeNull());
  });

  it('a refusal says so through the toast and takes the control away', async () => {
    vi.mocked(api).takeBackMessage.mockResolvedValue({
      ok: false, error: 'The agent has already started on this message.',
    } as never);
    render(shell(<Chat />));
    await screen.findByPlaceholderText('Message the Dojo');
    await act(async () => { emitFrame('agent:status', { agentId: AGENT, status: 'working' }); });
    await typeAndSend('one more thing');
    await echo('one more thing');
    await waitFor(() => expect(takeBack()).not.toBeNull());
    fireEvent.click(takeBack()!);
    await waitFor(() => expect(takeBack()).toBeNull());
    await waitFor(() => expect(toasts().some((t) => t.level === 'info' && t.message === 'The agent has already started on this message.')).toBe(true));
    expect(mark()).toBeNull();
  });

  it('a message sent while the agent was idle never shows the control', async () => {
    render(shell(<Chat />));
    await screen.findByPlaceholderText('Message the Dojo');
    await typeAndSend('one more thing');
    await echo('one more thing');
    await waitFor(() => expect(screen.queryByText('one more thing')).not.toBeNull());
    expect(takeBack()).toBeNull();
  });

  it('a history row the server marks as called off shows the mark', async () => {
    vi.mocked(api).getChatHistory.mockResolvedValue({
      ok: true,
      data: [{
        id: 'h1', role: 'user', content: 'one more thing', createdAt: new Date().toISOString(),
        modelId: null, attachments: null, source: null, origin: null, conversationId: null,
        displayKind: null, calledOff: true,
      } as never],
    } as never);
    render(shell(<Chat />));
    await waitFor(() => expect(mark()).not.toBeNull());
    expect(takeBack()).toBeNull();
  });
});