import { expect, it } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { show, stub } from './helpers/room';

const said = (unread: number) => ({ ok: true, data: { unread, welcome: [], through: null } });
const count = () => screen.queryByRole('img', { name: / new$/ })?.textContent ?? null;

it('asks again on a change and on return to the page, and keeps the count when the answer fails', async () => {
  stub.summary.mockResolvedValue(said(1));
  show();
  expect(await screen.findByRole('img', { name: '1 new' })).toBeTruthy();
  stub.summary.mockResolvedValue(said(2));
  await act(async () => { stub.heard['activity:changed'](); });
  await waitFor(() => expect(count()).toBe('2'));
  stub.summary.mockResolvedValue(said(4));
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await waitFor(() => expect(count()).toBe('4'));
  stub.summary.mockResolvedValue({ ok: false, error: 'down' });
  await act(async () => { window.dispatchEvent(new Event('pageshow')); });
  expect(count()).toBe('4');
});
