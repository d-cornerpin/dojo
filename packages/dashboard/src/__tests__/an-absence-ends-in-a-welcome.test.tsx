import { fireEvent, waitFor, type RenderResult } from '@testing-library/react';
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
import { box, brought, comeHome, later, sign, summary, welcome } from './helpers/welcome';

let page: RenderResult;
beforeEach(async () => { page = await comeHome(); });
afterEach(() => { page.unmount(); vi.restoreAllMocks(); });

it('comes at the first sign after ten minutes without one, and not before', async () => {
  summary(brought('fare', 7, 'The fare dropped'));
  later(9);
  await sign();
  expect(welcome()).toBeNull();
  later(10);
  await sign();
  await waitFor(() => expect(welcome()).toBeTruthy());
});

it('stays away from a draft, and what came is greeted another time', async () => {
  summary(brought('fare', 7, 'The fare dropped'));
  fireEvent.change(box(), { target: { value: 'Half a thought' } });
  later(10);
  await sign();
  expect(welcome()).toBeNull();
  expect(api.markGreeted).not.toHaveBeenCalled();
});
