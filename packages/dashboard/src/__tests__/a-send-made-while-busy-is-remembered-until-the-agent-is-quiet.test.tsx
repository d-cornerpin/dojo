// A send remembered as waiting follows the page's own working state: it is kept while the
// page says the agent is working, and forgotten when working turns false or the page switches
// agent; taken-back sends are removed.
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock('../hooks/useWebSocket', async () => ({ useWebSocket: (await import('./helpers/frames')).fakeUseWebSocket }));

import { useWaitingSends } from '../hooks/useWaitingSends';

describe('a send made while busy is remembered until the agent is quiet', () => {
  const open = (agentId: string, isWorking: boolean) => renderHook(
    ({ agent, working }: { agent: string; working: boolean }) => useWaitingSends(agent, working),
    { initialProps: { agent: agentId, working: isWorking } },
  );

  it('noteSent remembers a send made while working and ignores one made while idle', () => {
    const { result } = open('a1', true);
    act(() => { result.current.noteSent('m1', true); });
    expect(result.current.waitingIds.has('m1')).toBe(true);
    act(() => { result.current.noteSent('m2', false); });
    expect(result.current.waitingIds.has('m2')).toBe(false);
  });

  it('working turning false empties the set', () => {
    const { result, rerender } = open('a1', true);
    act(() => { result.current.noteSent('m1', true); });
    rerender({ agent: 'a1', working: false });
    expect(result.current.waitingIds.size).toBe(0);
  });

  it('switching to another agent empties the set', () => {
    const { result, rerender } = open('a1', true);
    act(() => { result.current.noteSent('m1', true); });
    rerender({ agent: 'a2', working: true });
    expect(result.current.waitingIds.size).toBe(0);
  });

  it('takenBack removes only that send', () => {
    const { result } = open('a1', true);
    act(() => { result.current.noteSent('m1', true); result.current.noteSent('m2', true); });
    act(() => { result.current.takenBack('m1'); });
    expect(result.current.waitingIds.has('m1')).toBe(false);
    expect(result.current.waitingIds.has('m2')).toBe(true);
  });
});
