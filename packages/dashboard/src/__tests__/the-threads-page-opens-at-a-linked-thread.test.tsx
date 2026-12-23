import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const getMsgs = vi.fn();
vi.mock('../lib/api', () => ({ getInterAgentMessages: (...a: unknown[]) => getMsgs(...a) }));
vi.mock('../hooks/useWebSocket', () => ({
  useWebSocket: () => ({ subscribe: () => () => {}, reconnectCount: 0 }),
}));
vi.mock('../components/ActiveAgentProvider', () => ({
  useActiveAgent: () => ({ agentId: 'a1', agentName: 'Alpha' }),
}));

import { InterAgentLane } from '../pages/InterAgentLane';

const msg = (id: string, threadId: string, content: string) => ({
  id, threadId, content, createdAt: '2026-01-01T00:00:00Z', senderName: 'Beta', sourceAgentId: 'b1',
});
const OLDER_LINE = 'That thread is older than the newest 200 messages shown here.';

beforeEach(() => { getMsgs.mockReset(); });

describe('The Threads page opens at a linked thread', () => {
  it('rings the tile of the linked thread, and only that one', async () => {
    getMsgs.mockResolvedValueOnce({ ok: true, data: [msg('m1', 'th-1', 'first thread'), msg('m2', 'th-2', 'second thread')] });
    const { container } = render(
      <MemoryRouter initialEntries={['/interagent?thread=th-2']}><InterAgentLane /></MemoryRouter>,
    );
    expect(await screen.findByText('second thread')).toBeTruthy();
    const ringed = Array.from(container.querySelectorAll('.tile')).filter((t) => t.classList.contains('ring-cp-teal/40'));
    expect(ringed).toHaveLength(1);
    expect(ringed[0].textContent).toContain('second thread');
  });

  it('says so when the linked thread is not among the loaded ones', async () => {
    getMsgs.mockResolvedValueOnce({ ok: true, data: [msg('m1', 'th-1', 'first thread'), msg('m2', 'th-2', 'second thread')] });
    const { container } = render(
      <MemoryRouter initialEntries={['/interagent?thread=gone']}><InterAgentLane /></MemoryRouter>,
    );
    expect(await screen.findByText(OLDER_LINE)).toBeTruthy();
    expect(Array.from(container.querySelectorAll('.tile')).some((t) => t.classList.contains('ring-cp-teal/40'))).toBe(false);
  });

  it('rings nothing and shows no line without a link', async () => {
    getMsgs.mockResolvedValueOnce({ ok: true, data: [msg('m1', 'th-1', 'first thread'), msg('m2', 'th-2', 'second thread')] });
    const { container } = render(
      <MemoryRouter initialEntries={['/interagent']}><InterAgentLane /></MemoryRouter>,
    );
    expect(await screen.findByText('second thread')).toBeTruthy();
    expect(screen.queryByText(OLDER_LINE)).toBeNull();
    expect(Array.from(container.querySelectorAll('.tile')).some((t) => t.classList.contains('ring-cp-teal/40'))).toBe(false);
  });

  it('shows no line while the list is still loading', () => {
    getMsgs.mockReturnValueOnce(new Promise(() => {}));
    render(
      <MemoryRouter initialEntries={['/interagent?thread=gone']}><InterAgentLane /></MemoryRouter>,
    );
    expect(screen.getByText('Loading...')).toBeTruthy();
    expect(screen.queryByText(OLDER_LINE)).toBeNull();
  });
});
