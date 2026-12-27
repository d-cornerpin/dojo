// The person sees the words the agent tried to send and that they did not go; a send refused before it was tried is
// the agent's own affair.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import { withRoutingState } from '@dojo/shared';
import * as api from '../lib/api';
import { chatPage } from './helpers/chat-shell';

const row = (id: string, role: string, content: unknown, more = {}) => ({
  id, role, createdAt: new Date().toISOString(), modelId: null, source: null, origin: null, conversationId: null, displayKind: null, attachments: null,
  content: typeof content === 'string' ? content : JSON.stringify(content), ...more,
});
const send = [
  row('r1', 'assistant', [{ type: 'tool_use', id: 'c1', name: 'imessage_send', input: { recipient: '+12025550100', message: 'On my way' } }]),
  row('t1', 'tool', [{ type: 'tool_result', tool_use_id: 'c1', content: 'iMessage NOT sent', is_error: true }]),
];
const after = row('r2', 'assistant', 'I will try again later.');

async function show(rows: unknown[]): Promise<void> {
  vi.mocked(api).getAgent.mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
  vi.mocked(api).getChatHistory.mockImplementation((async (_id: string, _l?: number, before?: string) => ({ ok: true, data: before ? [] : rows })) as unknown as typeof api.getChatHistory);
  render(chatPage);
  await screen.findByText('I will try again later.');
}

afterEach(() => { vi.resetAllMocks(); });

describe('a send that did not go', () => {
  it('keeps its bubble, with the reason, when it was tried', async () => {
    await show([...send, row('s1', 'system', `[Reply routed via ${withRoutingState('iMessage to a neighbour', 'not delivered', 'no such buddy')}]`), after]);
    expect(screen.getByText('On my way')).toBeTruthy();
    expect(screen.getByText(/not delivered by iMessage to a neighbour.*no such buddy/)).toBeTruthy();
  });

  it('has no bubble when it was refused', async () => {
    await show([...send, after]);
    expect(screen.queryByText('On my way')).toBeNull();
  });
});
