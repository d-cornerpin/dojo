// A message sent with files and no words shows the files, not the words the composer sends in their place.
import { it, expect, vi } from 'vitest';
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

import * as api from '../lib/api';
import { chatPage } from './helpers/chat-shell';

it('shows the file and no stand-in words', async () => {
  vi.mocked(api).getAgent.mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
  vi.mocked(api).getChatHistory.mockImplementation((async (_id: string, _l?: number, before?: string) => ({ ok: true, data: before ? [] : [{
    id: 'u1', role: 'user', content: '(attached files)', createdAt: new Date().toISOString(), source: null, origin: null,
    attachments: [{ fileId: 'f', filename: 'trip.pdf', mimeType: 'application/pdf', size: 9, path: '/home/.dojo/uploads/primary/1_trip.pdf', category: 'pdf' }],
  }] })) as unknown as typeof api.getChatHistory);
  render(chatPage);
  expect(await screen.findByText('trip.pdf')).toBeTruthy();
  expect(screen.queryByText('(attached files)')).toBeNull();
});
