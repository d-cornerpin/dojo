// The files held from a refused message belong to the agent it was written for: they are not on
// another agent's composer and do not go out with a message to that agent.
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

describe('files kept from a refused send', () => {
  it('stay with their agent', async () => {
    const kept = { fileId: 'f1', filename: 'for-a.txt', mimeType: 'text/plain', size: 1, path: '/tmp/x', category: 'text' };
    vi.mocked(api).getAgent.mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
    vi.mocked(api).uploadFiles.mockResolvedValue({ ok: true, data: [kept] } as never);
    vi.mocked(api).sendMessage.mockResolvedValue({ ok: false, error: 'busy', status: 400 } as never);
    const { container } = render(chatPage);
    const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
    const sendBox = () => act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }); });
    const chips = () => screen.queryAllByLabelText('Remove for-a.txt').length;

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => { fireEvent.change(input, { target: { files: [new File(['x'], 'for-a.txt')] } }); });
    fireEvent.change(box(), { target: { value: 'hello A' } });
    await sendBox();
    await waitFor(() => expect(box().value, 'the refused text did not come back').toBe('hello A'));
    expect(chips()).toBe(1);

    await act(async () => { fireEvent.click(screen.getByText('switch-agent')); });
    expect(chips(), "the first agent's file showed on the second").toBe(0);
    fireEvent.change(box(), { target: { value: 'hello B' } });
    await sendBox();
    await waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api).sendMessage.mock.calls[1]).toEqual(['agent-two', 'hello B', undefined, expect.any(String), undefined]);
  });

  it('a refusal heard on another agent is back whole in its own box after switching back', async () => {
    vi.mocked(api).getAgent.mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
    let refuse: (v: unknown) => void = () => {};
    vi.mocked(api).sendMessage.mockReturnValue(new Promise((r) => { refuse = r; }) as never);
    render(chatPage);
    const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
    const long = 'abc '.repeat(60).trim();
    fireEvent.change(box(), { target: { value: long } });
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }); });
    await act(async () => { fireEvent.click(screen.getByText('switch-agent')); });
    await act(async () => { refuse({ ok: false, error: 'busy', status: 400 }); });
    expect(box().value, 'the first agent\'s words showed on the second').toBe('');
    await act(async () => { fireEvent.click(screen.getByText('switch-back')); });
    expect(box().value).toBe(long);
  });
});
