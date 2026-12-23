// On the dashboard the last long note of a turn that ends with little or nothing is shown as the reply, live and after a reload.
import { it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { NO_REPLY_CLOSED_MARKER, WORKING_NOTE_PREFIX } from '@dojo/shared';
import { emitFrame, resetFrames } from './helpers/frames';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value };
});

import * as api from '../lib/api';
import { Chat } from '../pages/Chat';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';

const ASK = 'Give me some choices for Friday.';
const long = (start: string, times = 24) => `${start} ${'It takes about two hours and suits everyone. '.repeat(times)}`.trim();
const FIRST = long('I could begin with the calendar.', 30);
const CHOICES = long('Four ways to go: a roast, a stew, pizza, or a table out.');
const THOUGHT = long('The reply is out, so nothing is left to add.', 10);
const SHORT = 'You have the four choices.';
type Row = { id: string; role: 'user' | 'assistant' | 'system'; content: string; createdAt: string; conversationId?: string };
let seq = 0;
const row = (role: Row['role'], content: string): Row => ({ id: `r${++seq}`, role, content, createdAt: `2020-01-01T00:00:${10 + seq}.000Z`, ...(role === 'user' ? { conversationId: 'owner' } : {}) });
const note = (text: string): Row => row('system', `${WORKING_NOTE_PREFIX}${text}`);

const shell = (page: ReactElement) => (
  <MemoryRouter>
    <OrbProvider>
      <ActiveAgentProvider>
        <RightDockProvider>
          <TechniqueSessionProvider>{page}</TechniqueSessionProvider>
        </RightDockProvider>
      </ActiveAgentProvider>
    </OrbProvider>
  </MemoryRouter>
);

const feed = async (rows: Row[]): Promise<HTMLElement> => {
  localStorage.setItem('dojo_wordy_mode', 'false');
  vi.mocked(api.getChatHistory).mockImplementation((async (_a: string, _l?: number, before?: string) => ({ ok: true, data: before === undefined ? rows : [] })) as never);
  vi.mocked(api.getAgent).mockResolvedValue({ ok: true, data: { id: 'a-0001', name: 'the agent', status: 'idle' } } as never);
  const { container } = render(shell(<Chat />));
  await waitFor(() => expect(container.textContent).toContain('choices for Friday'));
  return container;
};
/** Is this note drawn as the collapsed, dimmed button? */
const dimmed = (root: HTMLElement, text: string): boolean => Array.from(root.querySelectorAll('button[aria-expanded]'))
  .some((b) => (b.textContent ?? '').startsWith(text.slice(0, 40)) && (b.textContent ?? '').length < 100);

beforeEach(() => {
  resetFrames();
  vi.stubGlobal('fetch', () => Promise.resolve(new Response('{"ok":false}', { status: 503, headers: { 'content-type': 'application/json' } })));
});

it.each([['a short last line', () => [row('assistant', SHORT)]], ['silence after a start line', () => [row('system', NO_REPLY_CLOSED_MARKER)]]])('after %s only the last long note is the reply', async (_name, end) => {
  const root = await feed([row('user', ASK), row('assistant', 'On it.'), note(FIRST), note(CHOICES), note(THOUGHT), ...end()]);
  await waitFor(() => expect(dimmed(root, FIRST)).toBe(true));
  expect(dimmed(root, THOUGHT)).toBe(true);
  expect(root.textContent).toContain(CHOICES);
  expect(dimmed(root, CHOICES)).toBe(false);
});

it('live, it waits for the last line to end', async () => {
  const root = await feed([row('user', ASK), row('assistant', 'On it.'), note(CHOICES)]);
  const agentId = vi.mocked(api.getChatHistory).mock.calls.at(-1)?.[0] as string;
  await waitFor(() => expect(dimmed(root, CHOICES)).toBe(true));
  emitFrame('chat:chunk', { agentId, messageId: 'last', content: SHORT, done: false, turnKind: 'user' });
  await waitFor(() => expect(root.textContent).toContain(SHORT));
  expect(dimmed(root, CHOICES)).toBe(true);
  emitFrame('chat:chunk', { agentId, messageId: 'last', content: '', done: true, turnKind: 'user' });
  await waitFor(() => expect(dimmed(root, CHOICES)).toBe(false));
});

it.each([
  ['the last reply is a full one', ASK, [row('assistant', `${CHOICES} Pick one.`)]],
  ['the request came by text', `[SOURCE: IMESSAGE FROM Sam (+12025550100) - this person texted you.] ${ASK}`, [row('assistant', SHORT)]],
])('it stays dimmed when %s', async (_name, ask, end) => {
  const root = await feed([row('user', ask), row('assistant', 'On it.'), note(CHOICES), ...end]);
  await waitFor(() => expect(dimmed(root, CHOICES)).toBe(true));
});
