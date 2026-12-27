import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const getMsgs = vi.fn();
vi.mock('../lib/api', () => ({ getInterAgentMessages: () => getMsgs() }));
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ subscribe: () => () => {}, reconnectCount: 0 }) }));
vi.mock('../components/ActiveAgentProvider', () => ({ useActiveAgent: () => ({ agentId: 'a1', agentName: 'Alpha' }) }));

import { InterAgentLane } from '../pages/InterAgentLane';

// Rows as the route gives them: the agent's own turns are stored blocks with no sender.
const row = (id: string, role: string, content: unknown, from: string | null = null) => ({
  id, role, threadId: 't1', createdAt: '2026-01-01T00:00:00Z', recipientName: 'Alpha', senderName: from, sourceAgentId: from,
  content: typeof content === 'string' ? content : JSON.stringify(content),
});

it('shows what was said, a call as its short line, and a result not at all', async () => {
  getMsgs.mockResolvedValue({ ok: true, data: [
    row('m1', 'user', '[A2A: from Beta] Is the hall booked?', 'Beta'),
    row('m2', 'assistant', [{ type: 'text', text: 'Looking now.' }, { type: 'tool_use', id: 'c1', name: 'web_search', input: { query: 'hall' } }]),
    row('m3', 'tool', [{ type: 'tool_result', tool_use_id: 'c1', content: 'Ten results' }]),
    row('m4', 'assistant', [{ type: 'tool_use', id: 'c2', name: 'work_update', input: { action: 'hand_in', note: 'Filed' } }]),
    row('m5', 'tool', [{ type: 'tool_result', tool_use_id: 'c2', content: 'Handed in' }]),
    row('m6', 'assistant', [{ type: 'tool_use', id: 'c3', name: 'send_to_agent', input: { agent: 'Beta', intent: 'ANSWER', payload: 'Yes, it is booked.' } }]),
    row('m7', 'assistant', 'Old rows are plain words.'),
  ] });
  const { container } = render(<MemoryRouter><InterAgentLane /></MemoryRouter>);
  expect(await screen.findByText('Is the hall booked?')).toBeTruthy();
  expect(screen.getByText('Looking now.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'searched the web' })).toBeTruthy();
  expect(container.textContent).not.toMatch(/tool_use|tool_result|Ten results|Handed in|an agent/);
  expect(screen.getByText('To Beta: Yes, it is booked.')).toBeTruthy();
  expect(screen.getByText('Old rows are plain words.')).toBeTruthy();
  expect(screen.getByText('4 messages')).toBeTruthy();
  expect(screen.getByText('to Alpha')).toBeTruthy();
});

const call = (id: string, name: string, input: Record<string, unknown>, result?: string) => [
  row(id, 'assistant', [{ type: 'tool_use', id, name, input }]),
  ...(result ? [row(id + 'r', 'tool', [{ type: 'tool_result', tool_use_id: id, content: result }])] : []),
];

it.each([
  ['the job given to a new helper', call('a', 'spawn_agent', { name: 'Beta', system_prompt: 'You cook.', initial_message: 'Plan supper.' }, 'Agent spawned successfully.'), 'To Beta: Plan supper.'],
  ['a helper with a role and no first message', call('b', 'spawn_agent', { name: 'Beta', system_prompt: 'You cook.' }), 'To Beta: You cook.'],
  ['a final report', call('c', 'complete_task', { status: 'complete', summary: 'Supper planned.', results: 'Soup.' }), 'Supper planned.\n\nSoup.'],
  ['a payload beside an empty message', call('d', 'send_to_agent', { agent: 'Beta', message: '', payload: 'Soup it is.' }), 'To Beta: Soup it is.'],
  ['a dropped send', call('e', 'send_to_agent', { agent: 'Beta', payload: 'Soup?' }, 'Message not sent, too similar.'), 'Not sent. To Beta: Soup?\n(Message not sent, too similar.)'],
  ['a refused send', call('f', 'send_to_agent', { agent: 'Beta', payload: 'Soup?' }, 'Thread 1a2b has reached the maximum of 20 messages.'), 'Not sent. To Beta: Soup?\n(Thread 1a2b has reached the maximum of 20 messages.)'],
  ['a job the engine dropped', call('g', 'spawn_agent', { name: 'Beta', initial_message: 'Plan supper.' }, 'Agent spawned successfully.\nMessage not delivered: SENDER_TERMINATED'), 'Not sent. To Beta: Plan supper.\n(Agent spawned successfully.\nMessage not delivered: SENDER_TERMINATED)'],
  ['a reply the engine itself took', call('h', 'send_to_agent', { agent: 'system', payload: 'Done.' }, '[A2A:COMPLETE] The engine took your reply to its own request; the task on this thread is handed in. Nothing was sent to any agent.'), 'To system: Done.'],
  ['a word to a group with nobody else in it', call('i', 'broadcast_to_group', { group_id: 'g', message: 'Soup?' }, 'No other active agents in this group.'), 'Not sent. To the group: Soup?\n(No other active agents in this group.)'],
  ['whom a broadcast missed', call('j', 'broadcast_to_group', { group_id: 'g', message: 'Soup?' }, 'Broadcast sent to 1 agent(s): Beta. Not reached: Gamma.'), 'To the group: Soup?\nNot reached: Gamma.'],
])('keeps %s', async (_what, rows, words) => {
  getMsgs.mockResolvedValue({ ok: true, data: rows });
  const { container } = render(<MemoryRouter><InterAgentLane /></MemoryRouter>);
  await screen.findByText('1 message');
  expect(container.querySelector('pre')?.textContent).toBe(words);
});
