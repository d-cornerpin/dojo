import { act, fireEvent, screen, within, type RenderResult } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
import { box, brought, comeHome, welcome } from './helpers/welcome';

let page: RenderResult;
beforeEach(async () => { page = await comeHome(brought('fare', 7, 'The fare dropped')); });
afterEach(() => page.unmount());

it('shows what came once, in the welcome, and marks nothing seen while he types', async () => {
  expect(within(welcome()!).getByText('The fare dropped')).toBeTruthy();
  expect(screen.getAllByText('The fare dropped')).toHaveLength(1);
  expect(vi.mocked(api.markGreeted).mock.calls).toEqual([[7]]);
  fireEvent.change(box(), { target: { value: 'Thanks' } });
  fireEvent.keyDown(box(), { key: 'a' });
  expect(welcome()).toBeTruthy();
  expect(api.markActivitySeen).not.toHaveBeenCalled();
});

it.each([
  ['sends', () => { fireEvent.change(box(), { target: { value: 'Thanks' } }); fireEvent.keyDown(box(), { key: 'Enter' }); }],
  ['chooses Chat', () => fireEvent.click(screen.getByRole('button', { name: 'Chat' }))],
  ['presses Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
  ['changes agent', () => fireEvent.click(screen.getByText('switch-agent'))],
])('leaves when he %s', async (_, turn) => {
  await act(async () => { turn(); });
  expect(welcome()).toBeNull();
});

it('gives the message its place in the chat again', async () => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Chat' })); });
  expect(screen.getByText('The fare dropped').closest('[data-said]')).toBeTruthy();
});

it('opens Activity with the message he chose', async () => {
  await act(async () => { fireEvent.click(within(welcome()!).getByText('The fare dropped')); });
  expect(screen.getByTestId('where').textContent).toBe('/activity?open=fare');
  expect(welcome()).toBeNull();
});
