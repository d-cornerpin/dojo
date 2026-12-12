// ════════════════════════════════════════════════════════════════════════════
// ONE SLOT UNDER AN ANSWER.
//
// Every turn's last answer gets one slot under it, and that slot is created in
// exactly one place: the Chat page walks the history once (lib/turn-ends) to
// find which bubble ends each turn, and passes the walk's answer down as the
// bubble's `under` prop. The footer component itself renders nothing yet; the
// later items fill it. What this test pins is the WIRING: which rows get a
// footer, what calls each footer carries, which footer is the newest, and that
// a sentence picked from a footer goes out as the owner's message.
//
// The harness is the one the "chat follows the newest message" test uses: the
// api module is fully stubbed, the frame bus is fake, and the real Chat page
// loads history through the mocked getChatHistory.
// ════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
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

/** What the real Chat page passed to the footer, one entry per render. */
interface Captured {
  msg: { id: string; content: string };
  isNewest: boolean;
  working: boolean;
  wordyMode: boolean;
  calls: Array<{ name: string; input?: Record<string, unknown> }>;
  threadIds: string[];
  onPick: (sentence: string) => void;
}
const footerProps = vi.hoisted(() => [] as Captured[]);
vi.mock('../components/AnswerFooter', () => ({
  AnswerFooter: (props: Captured) => { footerProps.push(props); return null; },
}));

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
const toolRow = (id: string, name: string, useId: string) => ({
  id, role: 'assistant', createdAt: stamp(), conversationId: 'c1',
  content: JSON.stringify([{ type: 'tool_use', id: useId, name, input: { path: '/one' } }]),
});
const resultRow = (id: string, useId: string) => ({
  id, role: 'tool', createdAt: stamp(), conversationId: 'c1',
  content: JSON.stringify([{ type: 'tool_result', tool_use_id: useId, content: 'the result', is_error: false }]),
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

/** Open the chat with a stored history and wait until a row with `waitText` has rendered. */
async function openChat(historyRows: unknown[], waitText: string) {
  vi.mocked(api).getAgent.mockImplementation((async (id: string) => ({
    ok: true, data: { id, name: id, status: 'idle', inFlight: { turn: 0, background: 0 } },
  })) as unknown as typeof api.getAgent);
  vi.mocked(api).getChatHistory.mockImplementation((async (_id: string, _l?: number, before?: string) => (
    { ok: true, data: before ? [] : historyRows }
  )) as unknown as typeof api.getChatHistory);
  render(shell(<Chat />));
  await waitFor(() => expect(screen.queryByText(waitText)).not.toBeNull());
}

const captured = (id: string) => footerProps.filter((f) => f.msg.id === id);

// clearAllMocks, not resetAllMocks: the stubs' default implementations stay in
// place for every test; only the recorded calls are cleared between them.
beforeEach(() => { resetFrames(); footerProps.length = 0; vi.clearAllMocks(); });

describe('an answer has one slot for what goes under it', () => {
  it('puts one footer under a turn, carrying that turn\'s tool calls', async () => {
    await openChat([userRow('u1'), toolRow('a1', 'read_file', 't1'), resultRow('r1', 't1'), textRow('a2', 'the answer')], 'the answer');
    const underTheAnswer = captured('a2');
    expect(underTheAnswer.length, 'the turn\'s last answer has no footer').toBeGreaterThan(0);
    for (const f of underTheAnswer) {
      expect(f.calls).toHaveLength(1);
      expect(f.calls[0]?.name).toBe('read_file');
      expect(f.isNewest).toBe(true);
    }
    // Only the answer row gets one: the tool-call row renders as a pill, the tool row is hidden.
    expect(footerProps.some((f) => f.msg.id !== 'a2'), 'a row that is not the answer got a footer').toBe(false);
  });

  it('gives a turn with no tool call a footer whose calls are empty', async () => {
    await openChat([userRow('u1'), textRow('a2', 'the answer')], 'the answer');
    const underTheAnswer = captured('a2');
    expect(underTheAnswer.length).toBeGreaterThan(0);
    for (const f of underTheAnswer) expect(f.calls).toHaveLength(0);
  });

  it('gives each turn one footer and only the last of all is newest', async () => {
    await openChat([
      userRow('u1'), toolRow('a1', 'read_file', 't1'), resultRow('r1', 't1'), textRow('a2', 'the answer one'),
      userRow('u2'), toolRow('a3', 'read_file', 't2'), resultRow('r2', 't2'), textRow('a4', 'the answer two'),
    ], 'the answer one');
    const ids = [...new Set(footerProps.map((f) => f.msg.id))].sort();
    expect(ids, 'the footers are not one per turn\'s last answer').toEqual(['a2', 'a4']);
    for (const f of captured('a2')) expect(f.isNewest).toBe(false);
    for (const f of captured('a4')) expect(f.isNewest).toBe(true);
  });

  it('gives a streaming row no footer', async () => {
    await openChat([userRow('u1'), textRow('a2', 'the answer')], 'the answer');
    await act(async () => { emitFrame('chat:chunk', { agentId: AGENT, messageId: 's1', content: 'hello', done: false }); });
    expect(footerProps.some((f) => f.msg.id === 's1'), 'the streaming row got a footer').toBe(false);
  });

  it('sends a sentence picked from the footer through the composer', async () => {
    await openChat([userRow('u1'), textRow('a2', 'the answer')], 'the answer');
    const f = footerProps[0];
    expect(f, 'there is no footer to pick from').toBeDefined();
    await act(async () => { f.onPick('hello'); });
    expect(vi.mocked(api.sendMessage), 'picking a sentence did not send it').toHaveBeenCalledWith('primary', 'hello', undefined);
  });
});