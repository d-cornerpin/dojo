// The empty-chat heading names the agent being viewed, not the main agent.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act, waitFor, fireEvent } from '@testing-library/react';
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

afterEach(() => { vi.resetAllMocks(); });

describe('the empty chat heading', () => {
  it("names the viewed agent", async () => {
    vi.mocked(api).getSetting.mockResolvedValue({ ok: true, data: { value: 'Courier' } } as never);
    render(chatPage);
    await waitFor(() => expect(screen.queryByText('Chat with Courier')).not.toBeNull());
    await act(async () => { fireEvent.click(screen.getByText('switch-agent')); });
    await waitFor(() => expect(screen.queryByText('Chat with Second agent')).not.toBeNull());
  });
});
