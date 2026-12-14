// ONE PLAIN "BASED ON" LINE UNDER AN ANSWER THAT USED LOOKUPS.
//
// Under a turn's last answer, one small grey line names in plain words what the
// answer rests on ("Based on: searched the web, read a spreadsheet"). It is
// built from the engine's own tool records the Chat page already walks (the
// turnEnds finder hands the footer the turn's non-errored calls), never from
// the model's words. Nothing new names a tool: the line goes through the same
// toolFriendlyLabel / classifyTool the pills use.
//
// The harness is the one the "an answer has one slot" test uses: the api module
// is fully stubbed, the frame bus is fake, and the real Chat page loads history
// through the mocked getChatHistory. AnswerFooter is NOT mocked here: this test
// drives what the owner actually sees.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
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
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';

const stamp = () => new Date().toISOString();

// Every row carries a real conversationId: a null one would mark it as a
// background row, and the turn walk only keys on rows a human conversation shows.
const userRow = (id: string) => ({
  id, role: 'user', content: 'a request', createdAt: stamp(), conversationId: 'c1',
});
const textRow = (id: string, content: string) => ({
  id, role: 'assistant', content, createdAt: stamp(), conversationId: 'c1',
});
const toolRow = (id: string, blocks: Array<{ name: string; useId: string }>) => ({
  id, role: 'assistant', createdAt: stamp(), conversationId: 'c1',
  content: JSON.stringify(blocks.map((b) => ({ type: 'tool_use', id: b.useId, name: b.name, input: { path: '/one' } }))),
});
const resultRow = (id: string, useId: string, isError = false) => ({
  id, role: 'tool', createdAt: stamp(), conversationId: 'c1',
  content: JSON.stringify([{ type: 'tool_result', tool_use_id: useId, content: 'the result', is_error: isError }]),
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
  const view = render(shell(<Chat />));
  await waitFor(() => expect(screen.queryByText(waitText)).not.toBeNull());
  return view;
}

const basedOnLines = () => screen.queryAllByText(/^Based on:/);

beforeEach(() => { resetFrames(); vi.clearAllMocks(); });
afterEach(() => { localStorage.removeItem('dojo_wordy_mode'); vi.resetAllMocks(); });

describe('an answer says what it is based on', () => {
  it('names the turn\'s lookups once under the answer', async () => {
    await openChat([
      userRow('u1'),
      toolRow('a1', [{ name: 'web_search', useId: 't1' }, { name: 'sheets_read', useId: 't2' }]),
      resultRow('r1', 't1'), resultRow('r2', 't2'),
      textRow('a2', 'the answer'),
    ], 'the answer');
    expect(basedOnLines(), 'the line does not show once').toHaveLength(1);
    expect(basedOnLines()[0]?.textContent).toBe('Based on: searched the web, read a spreadsheet');
  });

  it('names only the lookups that succeeded when one errored', async () => {
    await openChat([
      userRow('u1'),
      toolRow('a1', [{ name: 'web_search', useId: 't1' }, { name: 'sheets_read', useId: 't2' }]),
      resultRow('r1', 't1', true), resultRow('r2', 't2'),
      textRow('a2', 'the answer'),
    ], 'the answer');
    expect(basedOnLines(), 'the line does not show once').toHaveLength(1);
    expect(basedOnLines()[0]?.textContent).toBe('Based on: read a spreadsheet');
  });

  it('says nothing under a turn whose only tool is an action', async () => {
    await openChat([
      userRow('u1'),
      toolRow('a1', [{ name: 'gmail_send', useId: 't1' }]),
      resultRow('r1', 't1'),
      textRow('a2', 'the answer'),
    ], 'the answer');
    expect(basedOnLines(), 'an action-only turn got a Based-on line').toHaveLength(0);
  });

  it('sits after the final answer, once, when the turn opens with a short line', async () => {
    const view = await openChat([
      userRow('u1'),
      textRow('a1', 'looking into it'),
      toolRow('a3', [{ name: 'web_search', useId: 't1' }]),
      resultRow('r1', 't1'),
      textRow('a4', 'the final answer'),
    ], 'the final answer');
    const text = view.container.textContent ?? '';
    const occurrences = text.split('Based on:').length - 1;
    expect(occurrences, 'the line shows more or less than once').toBe(1);
    expect(text.indexOf('Based on:'), 'the line sits after the final answer, not after the start line')
      .toBeGreaterThan(text.indexOf('the final answer'));
  });

  it('shows no line in wordy mode', async () => {
    localStorage.setItem('dojo_wordy_mode', 'true');
    await openChat([
      userRow('u1'),
      toolRow('a1', [{ name: 'web_search', useId: 't1' }, { name: 'sheets_read', useId: 't2' }]),
      resultRow('r1', 't1'), resultRow('r2', 't2'),
      textRow('a2', 'the answer'),
    ], 'the answer');
    expect(basedOnLines(), 'wordy mode shows no Based-on line').toHaveLength(0);
  });

  it('puts no line under an answer that is still streaming', async () => {
    const view = await openChat([
      userRow('u1'), toolRow('a1', [{ name: 'web_search', useId: 't1' }]), resultRow('r1', 't1'), textRow('a2', 'the answer'),
      userRow('u2'), toolRow('a3', [{ name: 'web_search', useId: 't2' }]), resultRow('r2', 't2'),
    ], 'the answer');
    await act(async () => { emitFrame('chat:chunk', { agentId: 'primary', messageId: 's1', content: 'streaming words', done: false }); });
    const text = view.container.textContent ?? '';
    expect(text, 'the streaming text did not show').toContain('streaming words');
    expect(basedOnLines(), 'a line for the finished answer, none for the streaming row').toHaveLength(1);
    expect(text.indexOf('Based on:'), 'the line does not show in the page text at all').toBeGreaterThanOrEqual(0);
    expect(text.indexOf('Based on:'), 'the line sits before the finished answer, not after it')
      .toBeGreaterThan(text.indexOf('the answer'));
    expect(text.indexOf('Based on:'), 'the line moved under the streaming text').toBeLessThan(text.indexOf('streaming words'));
  });
});
