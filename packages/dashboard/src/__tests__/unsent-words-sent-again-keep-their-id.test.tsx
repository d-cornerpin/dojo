// Words that came back to the box after a send with no answer are the same message when sent again unchanged.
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

const unreachable = { ok: false, error: 'The Dojo could not be reached.' } as never;
const refusal = { ok: false, status: 400, error: 'No.' } as never;
const fine = { ok: true, data: {} } as never;

beforeEach(() => {
  resetFrames();
  localStorage.clear();
  vi.mocked(api).getAgent.mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
});
afterEach(() => { vi.resetAllMocks(); });

const ids = () => vi.mocked(api).sendMessage.mock.calls.map((c) => c[3]);
const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const type = (value: string) => { fireEvent.change(box(), { target: { value } }); };

async function enter(expectedCalls: number) {
  fireEvent.keyDown(box(), { key: 'Enter' });
  await waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(expectedCalls));
}

/** Sends 'hello', which gets no answer twice and comes back to the box. */
async function unansweredSend() {
  const page = render(chatPage);
  await waitFor(() => expect(api.getChatHistory).toHaveBeenCalled());
  vi.mocked(api).sendMessage.mockResolvedValue(unreachable);
  type('hello');
  await enter(2);
  await waitFor(() => expect(box().value).toBe('hello'));
  return page;
}

describe('words back in the box after a send with no answer', () => {
  it('go again under the same id, also after a second failure and a reload of the page', async () => {
    const page = await unansweredSend();
    await enter(4);
    await waitFor(() => expect(box().value).toBe('hello'));
    page.unmount();
    render(chatPage);
    await waitFor(() => expect(box().value).toBe('hello'));
    vi.mocked(api).sendMessage.mockResolvedValue(fine);
    await enter(5);
    expect(new Set(ids()).size).toBe(1);
  });

  it('are a new message once edited', async () => {
    await unansweredSend();
    vi.mocked(api).sendMessage.mockResolvedValue(fine);
    type('hello again');
    await enter(3);
    expect(ids()[2]).not.toBe(ids()[0]);
  });

  it('are forgotten once the box is emptied', async () => {
    await unansweredSend();
    vi.mocked(api).sendMessage.mockResolvedValue(fine);
    type('');
    type('hello');
    await enter(3);
    expect(ids()[2]).not.toBe(ids()[0]);
  });

  it('that the server refused are a new message', async () => {
    render(chatPage);
    await waitFor(() => expect(api.getChatHistory).toHaveBeenCalled());
    vi.mocked(api).sendMessage.mockResolvedValue(refusal);
    type('hello');
    await enter(1);
    await waitFor(() => expect(box().value).toBe('hello'));
    await enter(2);
    expect(ids()[1]).not.toBe(ids()[0]);
  });
});
