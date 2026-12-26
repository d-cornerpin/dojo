import { act, fireEvent, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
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

import { brought, comeHome, welcome } from './helpers/welcome';

const jump = () => screen.queryByRole('button', { name: 'Jump to latest messages' });

it('offers the way down only once the welcome has left', async () => {
  const page = await comeHome(brought('fare', 7, 'The fare dropped'));
  const chat = welcome()!.closest('.dojo3-chat-scroll')!;
  const readUp = () => act(async () => { chat.scrollTop = 200; fireEvent.scroll(chat); });
  welcome()!.getBoundingClientRect = () => ({ top: 500 }) as DOMRect;
  await readUp();
  expect(jump()).toBeNull();
  await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); });
  await readUp();
  expect(jump()).toBeTruthy();
  page.unmount();
});
