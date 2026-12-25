// A refused send changes nothing about the work: a running turn keeps its Stop, and an idle
// agent's later background turn does not show as an awaited reply.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act, waitFor, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';
import { emitFrame, resetFrames } from './helpers/frames';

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

const frame = (userFacing: boolean) => act(() => { emitFrame('agent:status', { agentId: 'primary', status: 'working', userFacing }); });

async function sendRefused() {
  const box = screen.getByRole('textbox');
  fireEvent.change(box, { target: { value: 'hello' } });
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
  await waitFor(() => expect(api.sendMessage).toHaveBeenCalled());
}

async function arrive() {
  resetFrames();
  vi.mocked(api).getAgent.mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
  vi.mocked(api).sendMessage.mockResolvedValue({ ok: false, error: 'too large', status: 400 } as never);
  render(chatPage);
  await waitFor(() => expect(api.getChatHistory).toHaveBeenCalled());
}

describe('a refused send', () => {
  it('behind a running turn keeps Stop up', async () => {
    await arrive();
    frame(true);
    await sendRefused();
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeNull();
  });

  it('on an idle agent leaves no awaited reply behind', async () => {
    await arrive();
    await sendRefused();
    frame(false);
    expect(document.querySelector('.thinking-dots')).toBeNull();
  });
});
