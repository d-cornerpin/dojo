import { expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { item, press, row, rows, serve, show, stub } from './helpers/activity';

it('marks only the opened message, keeps it while it is open, and hands the keyboard on', async () => {
  serve(item(2), item(1));
  await show();
  await press(await screen.findByRole('button', { name: /Message 2/ }));
  expect(stub.seen.mock.calls).toEqual([[{ ids: ['m2'] }]]);
  await waitFor(() => expect(document.querySelector('#activity-m2 .newdot')).toBeNull());   // the read is on the page
  expect(rows()).toEqual(['m2', 'm1']);
  await press(document.querySelector<HTMLElement>('[aria-expanded="true"]')!);
  await waitFor(() => expect(rows()).toEqual(['m1']));
  expect(document.activeElement).toBe(row('Message 1'));
});
