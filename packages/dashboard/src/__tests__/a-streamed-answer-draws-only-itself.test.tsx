import { act, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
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
// Every answer drawn in regular chat goes through this once per drawing.
vi.mock('../lib/voice-markers', async () => {
  const real = await vi.importActual<typeof import('../lib/voice-markers')>('../lib/voice-markers');
  return { ...real, stripVoiceMarkers: vi.fn(real.stripVoiceMarkers) };
});

import * as api from '../lib/api';
import { stripVoiceMarkers } from '../lib/voice-markers';
import { chatPage } from './helpers/chat-shell';
import { emitFrame, resetFrames } from './helpers/frames';

const piece = (content: string, done = false) => act(async () => { emitFrame('chat:chunk', { agentId: 'primary', messageId: 'new', content, done }); });
const drawings = () => vi.mocked(stripVoiceMarkers).mock.calls.filter(([text]) => text === 'Said before').length;

beforeEach(() => { localStorage.clear(); resetFrames(); });

it('draws an earlier answer no more while a new one is written', async () => {
  vi.mocked(api.getChatHistory).mockResolvedValue({ ok: true, data: [{ id: 'old', role: 'assistant', content: 'Said before', createdAt: '2026-12-26T09:00:00Z' }] } as never);
  render(chatPage);
  await screen.findByText('Said before');
  await piece('One');
  const before = drawings();
  for (const word of [' two', ' three', ' four']) await piece(word);
  expect(screen.getByText('One two three four')).toBeTruthy();
  expect(drawings()).toBe(before);
  await piece(' five', true);
  expect(screen.getByText('One two three four five').closest('[data-said="new"]')?.querySelector('time')).toBeTruthy();
});
