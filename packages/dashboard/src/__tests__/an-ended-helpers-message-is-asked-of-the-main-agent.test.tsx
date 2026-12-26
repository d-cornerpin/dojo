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

it('opens the main chat, names the helper on the reference and sends the id there', async () => {
  serveMessage({ agentEnded: true });
  open();
  await answer('Ask Desk about this');
  expect(tag()).toBe('Ask Desk about Helper’s messageWhich train?');
  type('What was this?');
  send();
  await waitFor(() => expect(api.sendMessage).toHaveBeenCalledWith('main', 'What was this?', undefined, expect.any(String), 'm1'));
});
