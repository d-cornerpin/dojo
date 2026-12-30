// A message that handed him the Mac while he was away holds its two buttons in the welcome, for as long as the hand-over stands.
import { expect, it, vi } from 'vitest';
import { act, fireEvent, waitFor, within } from '@testing-library/react';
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
import { emitFrame } from './helpers/frames';
import { brought, comeHome, summary, welcome } from './helpers/welcome';

it('holds both buttons under that message alone, until he gives the Mac back there', async () => {
  const asking = brought('m2', 2, 'Please fill in Airport.');
  let yours: object[] = [{ ...asking, asks: { questions: ['Airport'], channel: 'dashboard' }, mac: { live: true } }];
  vi.mocked(api.getActivity).mockImplementation((async () => ({ ok: true, data: { items: yours } })) as never);
  vi.mocked(api.returnMac).mockImplementation(async () => { yours = []; summary(); emitFrame('activity:changed'); return { ok: true, data: null }; });
  await comeHome(asking, brought('m1', 1, 'The report is done.'));
  const names = () => within(welcome()!).getAllByRole('button').map((b) => b.textContent!.replace(/^Desk.*?(?=Please|The)/, ''));
  await waitFor(() => expect(names()).toEqual(['Please fill in Airport.', 'Open the Mac', 'Return to agent', 'The report is done.', 'View all activity']));
  await act(async () => { fireEvent.click(within(welcome()!).getByRole('button', { name: 'Return to agent' })); });
  await waitFor(() => expect(names()).toEqual(['Please fill in Airport.', 'The report is done.', 'View all activity']));
  expect(vi.mocked(api.returnMac).mock.calls).toEqual([['m2']]);
});
