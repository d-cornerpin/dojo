// An answer's list and table are drawn, and its other lines are kept apart by the line breaks in its text.
import { expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => ({ useWebSocket: (await import('./helpers/frames')).fakeUseWebSocket }));
vi.mock('../hooks/useToast', async () => {
  const stub = (await import('./helpers/frames')).fakeToast();
  return { useToast: () => stub.value };
});

import * as api from '../lib/api';
import { chatPage } from './helpers/chat-shell';

it('shows a list, a table and an address line by line', async () => {
  const answer = 'Three places:\n- The hall\n- The barn\n\n| Place | Price |\n|---|---|\n| Hall | 90 |\n\n12 Lake Road\nSpringfield';
  vi.mocked(api.getAgent).mockResolvedValue({ ok: true, data: { id: 'primary', status: 'idle' } } as never);
  vi.mocked(api.getChatHistory).mockResolvedValue({ ok: true, data: [
    { id: 'a1', role: 'assistant', content: answer, createdAt: '2026-10-30T10:00:00.000Z', attachments: null, conversationId: null },
  ] } as never);
  const { container } = render(chatPage);
  await waitFor(() => expect(container.querySelector('.bubble-assistant')?.textContent).toContain('Springfield'));
  const said = container.querySelector('.bubble-assistant .whitespace-pre-wrap')!;
  expect([...said.querySelectorAll('li')].map((item) => item.textContent)).toEqual(['The hall', 'The barn']);
  expect([...said.querySelectorAll('tr')].map((row) => [...row.children].map((cell) => cell.textContent))).toEqual([['Place', 'Price'], ['Hall', '90']]);
  expect(said.textContent).toContain('12 Lake Road\nSpringfield');
});
