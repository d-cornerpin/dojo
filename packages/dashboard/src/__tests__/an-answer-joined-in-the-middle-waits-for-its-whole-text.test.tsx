// A page that opens, or loses its connection, while an answer is being written never shows it without its beginning
// or with a hole: it waits for the finished message.
import { it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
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
import { emitFrame, resetFrames } from './helpers/frames';

const piece = (content: string, at: number) => act(async () => { emitFrame('chat:chunk', { agentId: 'primary', messageId: 'new', content, at, done: false }); });

beforeEach(async () => {
  localStorage.clear();
  resetFrames();
  vi.mocked(api.getChatHistory).mockResolvedValue({ ok: true, data: [{ id: 'old', role: 'assistant', content: 'Said before', createdAt: '2026-12-26T09:00:00Z' }] } as never);
  render(chatPage);
  await screen.findByText('Said before');
});

it('shows nothing of an answer whose beginning it missed', async () => {
  await piece('and that is why', 40);
  expect(screen.queryByText(/and that is why/)).toBeNull();
});

it('leaves out what follows a hole', async () => {
  await piece('The shop', 0);
  await piece(' opens', 8);
  await piece(' tomorrow', 30);
  expect(screen.getByText('The shop opens')).toBeTruthy();
});
