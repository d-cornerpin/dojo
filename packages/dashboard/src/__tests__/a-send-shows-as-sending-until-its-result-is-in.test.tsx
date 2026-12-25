// A send with no result yet reads "sending", never as delivered.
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

const call = {
  id: 'r1', role: 'assistant', createdAt: new Date().toISOString(), modelId: null, source: null, origin: null,
  conversationId: null, displayKind: null, attachments: null,
  content: JSON.stringify([{ type: 'tool_use', id: 'c1', name: 'gmail_reply', input: { message_id: 'm1', body: 'On my way' } }]),
};

afterEach(() => { vi.resetAllMocks(); });

describe('a send still going out', () => {
  it('is labelled as sending', async () => {
    vi.mocked(api).getAgent.mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
    vi.mocked(api).getChatHistory.mockImplementation((async (_id: string, _l?: number, before?: string) => (
      { ok: true, data: before ? [] : [call] }
    )) as unknown as typeof api.getChatHistory);
    render(chatPage);
    await waitFor(() => expect(screen.queryByText('sending by email')).not.toBeNull());
    expect(screen.queryByText('sent via email reply')).toBeNull();
  });
});
