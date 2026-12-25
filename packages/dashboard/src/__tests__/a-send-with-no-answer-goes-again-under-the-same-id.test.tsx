// A send whose answer was lost goes once more under the same id, and is only then spoken of.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
const stub = await vi.hoisted(async () => (await import('./helpers/frames')).fakeToast());
vi.mock('../hooks/useToast', () => {
  return { useToast: () => stub.value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { chatPage } from './helpers/chat-shell';
import { resetFrames } from './helpers/frames';

const aboutTheSend = () => stub.calls.filter((t) => t.message.includes('Your message'));
const unreachable = { ok: false, error: 'The Dojo could not be reached.' } as never;

beforeEach(() => {
  resetFrames();
  stub.calls.length = 0;
  vi.mocked(api).getAgent.mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
});
afterEach(() => { vi.resetAllMocks(); });

async function send() {
  render(chatPage);
  await waitFor(() => expect(api.getChatHistory).toHaveBeenCalled());
  const box = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: 'hello' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  await waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(2));
  const ids = vi.mocked(api).sendMessage.mock.calls.map((c) => c[3]);
  expect(ids[0]).toEqual(expect.any(String));
  expect(ids[1]).toBe(ids[0]);
  return box;
}

describe('a send with no answer', () => {
  it('that succeeds the second time says nothing', async () => {
    vi.mocked(api).sendMessage.mockResolvedValueOnce(unreachable).mockResolvedValue({ ok: true, data: {} } as never);
    await send();
    expect(aboutTheSend()).toEqual([]);
  });

  it('twice says it may have arrived, never that it was not sent', async () => {
    vi.mocked(api).sendMessage.mockResolvedValue(unreachable);
    const box = await send();
    await waitFor(() => expect(box.value).toBe('hello'));
    const said = aboutTheSend()[0].message;
    expect(said).toContain('may or may not have arrived');
    expect(said).not.toContain('was not sent');
  });
});
