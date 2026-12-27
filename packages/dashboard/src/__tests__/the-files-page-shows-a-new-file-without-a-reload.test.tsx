// The open Files page asks again when the agent's turn ends and after a reconnect, keeping the list on screen.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { emitFrame, resetFrames, setReconnectCount } from './helpers/frames';

const getFiles = vi.fn();
vi.mock('../lib/api', () => ({ getAgentFiles: (...a: unknown[]) => getFiles(...a) }));
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
vi.mock('../components/ActiveAgentProvider', () => ({ useActiveAgent: () => ({ agentId: 'a1', agentName: 'Alpha' }) }));
vi.mock('../components/RightDockProvider', () => ({ useRightDock: () => ({ open: () => {} }) }));

import { Files } from '../pages/Files';

const list = (...names: string[]) => ({
  ok: true,
  data: { files: names.map((n) => ({ id: n, filename: n, mimeType: 'text/plain', size: 1, path: `/tmp/${n}`, createdAt: '2026-01-01T00:00:00Z' })) },
});

beforeEach(() => { getFiles.mockReset(); resetFrames(); });

describe('a new file on the open Files page', () => {
  it('appears when the turn ends, and after a reconnect', async () => {
    getFiles.mockResolvedValueOnce(list('one.txt'));
    const view = render(<Files />);
    await screen.findByText('one.txt');

    getFiles.mockResolvedValueOnce(list('one.txt', 'two.txt'));
    act(() => { emitFrame('agent:status', { agentId: 'a1', status: 'idle' }); });
    expect(screen.getByText('one.txt')).toBeTruthy();
    expect(await screen.findByText('two.txt')).toBeTruthy();

    getFiles.mockResolvedValueOnce(list('one.txt', 'two.txt', 'three.txt'));
    setReconnectCount(1);
    view.rerender(<Files />);
    expect(await screen.findByText('three.txt')).toBeTruthy();
  });
});
