import { expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { item, press, rows, serve, show, stub } from './helpers/activity';

it('tells nothing yet, all caught up, no match, failed and offline apart', async () => {
  serve(item(1, { seen: true }));
  await show();
  expect(await screen.findByText('You’re all caught up')).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'catamaran' } });
  expect(await screen.findByText('No matches')).toBeTruthy();
  await press(screen.getByRole('button', { name: 'Search all activity' }));
  expect(await screen.findByRole('button', { name: 'Show all activity' })).toBeTruthy();
  await press(screen.getByRole('button', { name: 'Show all activity' }));
  await waitFor(() => expect(rows()).toEqual(['m1']));

  stub.list.mockResolvedValueOnce({ ok: false, error: 'broken', status: 500 });
  await press(screen.getByRole('tab', { name: 'Files' }));
  expect(await screen.findByText(/broken/)).toBeTruthy();
  stub.list.mockResolvedValueOnce({ ok: false, error: 'Failed to fetch' });
  await press(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Waiting for your Dojo')).toBeTruthy();
  serve();
  await press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No activity yet')).toBeTruthy();
});
