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

it('sends plain words once the reference is taken off', async () => {
  serveMessage();
  open();
  await answer();
  fireEvent.click(screen.getByRole('button', { name: 'Remove message reference' }));
  await waitFor(() => expect(tag()).toBeNull());
  type('hello');
  send();
  await waitFor(() => expect(api.sendMessage).toHaveBeenCalledWith('helper', 'hello', undefined, expect.any(String), undefined));
});
