import { expect, it } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { changed, item, press, rows, serve, show, stub } from './helpers/activity';

it('offers it as soon as the older rows are in, without waiting for another change', async () => {
  const four = [item(4, { seen: true }), item(3), item(2), item(1)];
  serve(...four);
  // With a message open the reader is not to be moved, so an arrival waits behind the button.
  await show('/activity?open=m4');
  await waitFor(() => expect(rows()).toEqual(['m4', 'm3', 'm2']));
  serve(item(5), ...four);
  let answer!: (r: unknown) => void;
  stub.list.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
  await changed();
  await press(screen.getByRole('button', { name: 'Older messages' }));
  await act(async () => { answer({ ok: true, data: { items: [item(5), item(4)], next: 4, total: 5, open: 5 } }); });
  expect(await screen.findByRole('button', { name: /1 new message/ })).toBeTruthy();
  await waitFor(() => expect(rows()).toEqual(['m4', 'm3', 'm2', 'm1']));
});
