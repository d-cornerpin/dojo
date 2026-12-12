// A send the owner makes while the agent is busy is remembered as waiting until the
// agent goes quiet (idle, error, paused, or stopping); taken-back sends are removed.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ReactElement } from 'react';
import { emitFrame, resetFrames } from './helpers/frames';

vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import { useWaitingSends } from '../hooks/useWaitingSends';

beforeEach(() => { resetFrames(); });

describe('a send made while busy is remembered until the agent is quiet', () => {
  const open = (agentId: string) => renderHook(() => useWaitingSends(agentId));

  it('noteSent remembers a send made while working and ignores one made while idle', () => {
    const { result } = open('a1');
    act(() => { result.current.noteSent('m1', true); });
    expect(result.current.waitingIds.has('m1')).toBe(true);
    act(() => { result.current.noteSent('m2', false); });
    expect(result.current.waitingIds.has('m2')).toBe(false);
  });

  it.each([
    ['idle', { status: 'idle' }],
    ['error', { status: 'error' }],
    ['paused', { status: 'paused' }],
    ['a stopping frame', { status: 'working', stopping: true }],
  ])('an agent:status frame with %s empties the set', (_name, frame) => {
    const { result } = open('a1');
    act(() => { result.current.noteSent('m1', true); });
    act(() => { emitFrame('agent:status', { agentId: 'a1', ...frame }); });
    expect(result.current.waitingIds.size).toBe(0);
  });

  it('a frame for another agent or a working frame leaves the set alone', () => {
    const { result } = open('a1');
    act(() => { result.current.noteSent('m1', true); });
    act(() => { emitFrame('agent:status', { agentId: 'other', status: 'idle' }); });
    act(() => { emitFrame('agent:status', { agentId: 'a1', status: 'working' }); });
    expect(result.current.waitingIds.has('m1')).toBe(true);
  });

  it('takenBack removes only that send', () => {
    const { result } = open('a1');
    act(() => { result.current.noteSent('m1', true); result.current.noteSent('m2', true); });
    act(() => { result.current.takenBack('m1'); });
    expect(result.current.waitingIds.has('m1')).toBe(false);
    expect(result.current.waitingIds.has('m2')).toBe(true);
  });
});