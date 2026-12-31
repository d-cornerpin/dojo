import { expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { item, press, rows, serve, show, stub } from './helpers/activity';

it('adds the older rows, and keeps the ones shown when a page fails', async () => {
  serve(item(4), item(3), item(2), item(1));
  await show();
  const older = await screen.findByRole('button', { name: 'Older messages' });
  stub.list.mockResolvedValueOnce({ ok: false, error: 'no luck', status: 500 });
  await press(older);
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(rows()).toEqual(['m4', 'm3']);
  await press(retry);
  await waitFor(() => expect(rows()).toEqual(['m4', 'm3', 'm2', 'm1']));
  expect(screen.queryByRole('button', { name: 'Older messages' })).toBeNull();
});
