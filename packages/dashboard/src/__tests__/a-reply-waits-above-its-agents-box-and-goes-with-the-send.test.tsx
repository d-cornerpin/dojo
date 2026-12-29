import { expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});

import * as api from '../lib/api';
import { answer, box, open, send, serveMessage, tag, type } from './helpers/reply-shell';

it('keeps the draft, names the message, sends its id and quotes it in his bubble', async () => {
  serveMessage();
  open();
  await answer();
  expect(tag()).toBe('Reply to HelperWhich train?');
  expect(document.activeElement).toBe(box());
  type('The fast one');
  fireEvent.click(screen.getByRole('button', { name: 'show-main' }));
  await waitFor(() => expect(tag()).toBeNull());
  expect(box().value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'show-activity' }));
  await answer();
  expect(box().value).toBe('The fast one');
  expect(box().selectionStart).toBe(box().value.length);
  send();
  await waitFor(() => expect(document.querySelector('.reply-quote')?.textContent).toBe('Which train?'));
  expect(api.sendMessage).toHaveBeenCalledWith('helper', 'The fast one', undefined, expect.any(String), 'm1');
  expect(tag()).toBeNull();
});
