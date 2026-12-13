// A live-update listener that throws is logged and skipped; the other listeners still get the event.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { useEffect } from 'react';
import type { WsEvent } from '@dojo/shared';

vi.mock('../lib/api', () => ({ getToken: () => 'a.e30.b' }));

import { WebSocketProvider, useWebSocket } from '../hooks/useWebSocket';

class StandInSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static last: StandInSocket | null = null;
  readyState = StandInSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { StandInSocket.last = this; }
  send() {}
  close() {}
}

const sameType: WsEvent[] = [];
const wildcard: WsEvent[] = [];

function Listeners() {
  const { subscribe } = useWebSocket();
  useEffect(() => {
    const offs = [
      subscribe('agent:status', () => { throw new Error('broken listener'); }),
      subscribe('agent:status', (e) => { sameType.push(e); }),
      subscribe('*', (e) => { wildcard.push(e); }),
    ];
    return () => offs.forEach((off) => off());
  }, [subscribe]);
  return null;
}

beforeEach(() => {
  sameType.length = 0;
  wildcard.length = 0;
  vi.stubGlobal('WebSocket', StandInSocket);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('one broken listener does not silence the others', () => {
  it('delivers the event to the other listeners and logs the broken one once', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<WebSocketProvider><Listeners /></WebSocketProvider>);
    const ws = StandInSocket.last!;
    act(() => { ws.onopen?.(); });

    const frame = { type: 'agent:status', data: { agentId: 'a1', status: 'idle' } };
    act(() => { ws.onmessage?.({ data: JSON.stringify(frame) }); });
    expect(sameType).toHaveLength(1);
    expect(wildcard).toHaveLength(1);
    expect(errors).toHaveBeenCalledTimes(1);

    act(() => { ws.onmessage?.({ data: JSON.stringify(frame) }); });
    expect(sameType).toHaveLength(2);
    expect(wildcard).toHaveLength(2);
  });
});
