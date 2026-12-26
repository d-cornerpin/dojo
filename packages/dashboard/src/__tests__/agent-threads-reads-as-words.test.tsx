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
