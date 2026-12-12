// A NUMBERED CHOICE CAN BE ANSWERED WITH A TAP.
//
// When the agent asks a question and lists numbered options, each option is
// also a tap-to-send button under that answer while it is the newest message:
// one tap sends the option's words as the owner's answer. The buttons are the
// question's own options (never the bare number), only on the newest message,
// and never while the agent is working.
//
// The harness is the one the "an answer says what it is based on" test uses:
// the api module is fully stubbed, the frame bus is fake, and the real Chat
// page loads history through the mocked getChatHistory. AnswerFooter is NOT
// mocked here: this test drives what the owner actually sees.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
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
const userRow = (id: string, content = 'a request') => ({
  id, role: 'user', content, createdAt: stamp(), conversationId: 'c1',
});
const textRow = (id: string, content: string) => ({
  id, role: 'assistant', content, createdAt: stamp(), conversationId: 'c1',
});

const shell = (page: ReactElement) => (
  <MemoryRouter>
    <AuthProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider>{page}</TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></AuthProvider>
  </MemoryRouter>
);

/** Open the chat with a stored history and wait until the answer row has rendered. */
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

const QUESTION = 'Which one do you want?\n1. A (recommended)\n2. B\nAny other answer is fine.';
const choiceButtons = () => screen.queryAllByRole('button').filter(
  (b) => b.querySelector('.dojo3-canvas-chip__label') !== null,
);

beforeEach(() => { resetFrames(); vi.clearAllMocks(); });
afterEach(() => { localStorage.removeItem('dojo_wordy_mode'); vi.resetAllMocks(); });

describe('a numbered choice can be answered with a tap', () => {
  it('offers the question\'s options as buttons, and a tap sends the option\'s words', async () => {
    await openChat([userRow('u1'), textRow('a1', QUESTION)], 'Which one do you want?');
    const tapA = screen.queryByRole('button', { name: 'A' });
    expect(tapA, 'the option A is not a button').not.toBeNull();
    expect(screen.queryByRole('button', { name: 'B' }), 'the option B is not a button').not.toBeNull();
    expect(choiceButtons(), 'exactly the two options show').toHaveLength(2);
    await act(async () => { fireEvent.click(tapA!); });
    expect(api.sendMessage).toHaveBeenCalledWith(AGENT, 'A', undefined);
  });

  it('shows no buttons under a numbered how-to that asks nothing', async () => {
    await openChat([userRow('u1'), textRow('a1', 'To set up:\n1. Do this\n2. Do that\n3. Done')], 'To set up:');
    expect(choiceButtons(), 'a how-to got tap buttons').toHaveLength(0);
  });

  it('shows no buttons when the question offers six options', async () => {
    await openChat([userRow('u1'), textRow('a1', 'Which one?\n1. A\n2. B\n3. C\n4. D\n5. E\n6. F')], 'Which one?');
    expect(choiceButtons(), 'six options got tap buttons').toHaveLength(0);
  });

  it('the buttons go away once anything newer is in the chat', async () => {
    await openChat([userRow('u1'), textRow('a1', QUESTION)], 'Which one do you want?');
    expect(choiceButtons(), 'the buttons never showed to begin with').toHaveLength(2);
    await act(async () => { emitFrame('chat:message', { agentId: AGENT, message: { id: 'u2', role: 'user', content: 'a newer request', createdAt: stamp(), attachments: null, conversationId: 'c1' } }); });
    expect(choiceButtons(), 'a newer user row left the buttons up').toHaveLength(0);
    await act(async () => { emitFrame('chat:message', { agentId: AGENT, message: { id: 'a2', role: 'assistant', content: 'a newer answer', createdAt: stamp(), attachments: null, conversationId: 'c1' } }); });
    expect(choiceButtons(), 'a newer answer left the buttons up').toHaveLength(0);
  });

  it('shows no buttons while the agent is working', async () => {
    await openChat([userRow('u1'), textRow('a1', QUESTION)], 'Which one do you want?');
    expect(choiceButtons(), 'the buttons never showed to begin with').toHaveLength(2);
    await act(async () => { emitFrame('agent:status', { agentId: AGENT, status: 'working', userFacing: true }); });
    expect(choiceButtons(), 'the buttons showed while the agent works').toHaveLength(0);
  });
});