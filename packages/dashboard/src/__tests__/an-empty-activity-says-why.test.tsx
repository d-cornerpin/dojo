import { expect, it } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { item, press, rows, serve, show, stub } from './helpers/activity';

it('tells nothing yet, all caught up, no match, failed and offline apart', async () => {
  serve(item(1, { seen: true }));
  await show();
  expect(screen.getByText('You’re all caught up')).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'catamaran' } });
  expect(await screen.findByText('No matches')).toBeTruthy();
  await press(screen.getByRole('button', { name: 'Search all activity' }));
  expect(await screen.findByRole('button', { name: 'Show all activity' })).toBeTruthy();
  await press(screen.getByRole('button', { name: 'Show all activity' }));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  expect(rows()).toEqual(['m1']);

  stub.list.mockResolvedValueOnce({ ok: false, error: 'broken', status: 500 });
  await press(screen.getByRole('tab', { name: 'Files' }));
  expect(screen.getByText(/broken/)).toBeTruthy();
  stub.list.mockResolvedValueOnce({ ok: false, error: 'Failed to fetch' });
  await press(screen.getByRole('button', { name: 'Retry' }));
  expect(screen.getByText('Waiting for your Dojo')).toBeTruthy();
  serve();
  await press(screen.getByRole('button', { name: 'Try again' }));
  expect(screen.getByText('No activity yet')).toBeTruthy();
});
