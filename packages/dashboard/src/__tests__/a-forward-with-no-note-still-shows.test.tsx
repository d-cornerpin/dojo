// A mail forwarded with no added note still shows in regular chat, with who it went to,
// from the agent's own account and from the owner's.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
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

import * as api from '../lib/api';
import { chatPage } from './helpers/chat-shell';

const row = {
  id: 'r1', role: 'assistant', createdAt: new Date().toISOString(), modelId: null, source: null, origin: null,
  conversationId: null, displayKind: null, attachments: null,
  content: JSON.stringify([
    { type: 'tool_use', id: 'c1', name: 'gmail_forward', input: { message_id: 'm1', to: 'a@example.com' } },
    { type: 'tool_use', id: 'c2', name: 'user_gmail_forward', input: { message_id: 'm2', to: 'b@example.com' } },
  ]),
};

const results = {
  ...row, id: 'r2', role: 'tool',
  content: JSON.stringify(['c1', 'c2'].map((id) => ({ type: 'tool_result', tool_use_id: id, content: 'Forwarded' }))),
};

afterEach(() => { vi.resetAllMocks(); });

describe('a forward with no note', () => {
  it('draws a badge naming the recipient for each send', async () => {
    vi.mocked(api).getAgent.mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
    vi.mocked(api).getChatHistory.mockImplementation((async (_id: string, _l?: number, before?: string) => (
      { ok: true, data: before ? [] : [row, results] }
    )) as unknown as typeof api.getChatHistory);
    render(chatPage);
    await waitFor(() => expect(screen.queryByText('to a@example.com via email')).not.toBeNull());
    expect(screen.queryByText('to b@example.com via email')).not.toBeNull();
  });
});
