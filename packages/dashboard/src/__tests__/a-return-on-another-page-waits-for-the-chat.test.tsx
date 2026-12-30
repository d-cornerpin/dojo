import { waitFor, type RenderResult } from '@testing-library/react';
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
import { brought, comeHome, go, later, sign, summary, welcome } from './helpers/welcome';

let page: RenderResult;
beforeEach(async () => { page = await comeHome(); });
afterEach(() => { page.unmount(); vi.restoreAllMocks(); });

const returnOn = async (place: string) => {
  summary(brought('fare', 7, 'The fare dropped'));
  await go(place);
  later(10);
  await sign();
};

it('waits on another page, and comes once when the chat stands before him', async () => {
  await returnOn('/settings');
  await sign();
  expect(welcome()).toBeNull();
  expect(api.markGreeted).not.toHaveBeenCalled();
  expect(api.markActivitySeen).not.toHaveBeenCalled();
  await go('/');
  await waitFor(() => expect(welcome()).toBeTruthy());
  expect(vi.mocked(api.markGreeted).mock.calls).toEqual([[7]]);
  await go('/settings');
  await go('/');
  expect(welcome()).toBeNull();
});

it.each([['after another page', '/settings'], ['at his return', '/activity']])('stays away when he had Activity open %s', async (_, place) => {
  await returnOn(place);
  await go('/activity');
  await go('/');
  expect(welcome()).toBeNull();
  expect(api.markGreeted).not.toHaveBeenCalled();
});
