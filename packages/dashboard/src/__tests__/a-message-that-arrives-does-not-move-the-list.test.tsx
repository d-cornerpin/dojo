import { expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { changed, item, press, row, rows, serve, show, stub } from './helpers/activity';

const news = () => screen.queryByRole('button', { name: /new message/ });

it('waits behind one button while a message is open, and Mark all seen leaves it new', async () => {
  serve(item(2), item(1));
  await show();
  await press(row('Message 2'));
  serve(item(3), item(2, { seen: true }), item(1));
  await changed();
  await changed();
  expect(rows()).toEqual(['m2', 'm1']);
  expect(news()!.closest('[role="status"]')!.textContent).toBe('1 new message');
  await press(news()!);
  expect(rows()).toEqual(['m3', 'm1']);
  expect(news()).toBeNull();
  serve(item(4), ...(stub.all as ReturnType<typeof item>[]));
  await press(row('Message 3'));
  await press(screen.getByRole('button', { name: 'Mark all seen' }));
  expect(stub.seen).toHaveBeenLastCalledWith({ through: 3 });
});

it('takes its place at the top when nobody is reading, and is said once', async () => {
  serve(item(2), item(1));
  await show();
  serve(item(3), item(2), item(1));
  await changed();
  expect(rows()).toEqual(['m3', 'm2', 'm1']);
  expect(news()).toBeNull();
  expect(screen.getAllByText('1 new message')).toHaveLength(1);
});
