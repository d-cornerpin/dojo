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

it('puts both the words and the reference back', async () => {
  serveMessage();
  vi.mocked(api.sendMessage).mockResolvedValue({ ok: false, status: 400, error: 'No.' } as never);
  open();
  await answer();
  type('hello');
  send();
  await waitFor(() => expect(box().value).toBe('hello'));
  await waitFor(() => expect(tag()).toBe('Reply to HelperWhich train?'));
});
