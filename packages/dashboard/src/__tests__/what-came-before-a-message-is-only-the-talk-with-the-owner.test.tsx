import { expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { item, press, serve, show, stub } from './helpers/activity';

const said = (id: string, role: string, content: string, more = {}) =>
  ({ id, agentId: 'helper', role, content, createdAt: '2026-06-01T09:00:00Z', ...more });

it('shows the last two owner-visible lines, never tool traffic or a contact\'s words', async () => {
  serve(item(1));
  stub.history.mockResolvedValue({ ok: true, data: [
    said('a', 'user', 'An older question'), said('b', 'user', 'Which **train**?'), said('c', 'assistant', 'I am looking.'),
    said('d', 'assistant', JSON.stringify([{ type: 'tool_use', id: 't', name: 'web_search', input: { q: 'secret-query' } }])),
    said('e', 'tool', JSON.stringify([{ type: 'tool_result', tool_use_id: 't', content: 'raw-result' }])),
    said('f', 'user', 'Words of a contact', { conversationId: 'k', origin: { kind: 'user', relation: 'contact' } }),
    said('g', 'assistant', 'An answer to the contact', { conversationId: 'k' }),
  ] });
  await show();
  await press(await screen.findByRole('button', { name: /Message 1/ }));
  const lines = () => [...document.querySelectorAll('.arrival__before p')].map((p) => p.textContent);
  await waitFor(() => expect(lines()).toEqual(['You Which train?', 'Helper I am looking.']));
  expect(stub.history).toHaveBeenCalledWith('helper', 40, 'm1');
  expect(screen.queryByText(/secret-query|raw-result/)).toBeNull();
});
