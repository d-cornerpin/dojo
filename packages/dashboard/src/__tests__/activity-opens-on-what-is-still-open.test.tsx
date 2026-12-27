import { expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { changed, item, press, row, rows, serve, show, stub } from './helpers/activity';

const asks = { questions: ['Which day?'], channel: 'dashboard' };
const tab = (name: RegExp) => screen.getByRole('tab', { name });
const close = () => press(document.querySelector<HTMLElement>('[aria-expanded="true"]')!);

it('lists the new and the waiting ones; an answered or closed one stands under All and says so', async () => {
  serve(item(3), item(2, { seen: true, asks }), item(1, { seen: true, repliedAt: Date.now() }), item(0, { seen: true, doneAt: Date.now() }));
  await show();
  expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Open2', 'All', 'Files']);
  expect(rows()).toEqual(['m3', 'm2']);
  await press(tab(/All/));
  await press(screen.getByRole('button', { name: 'Older messages' }));
  expect(rows()).toEqual(['m3', 'm2', 'm1', 'm0']);
  expect(screen.getAllByText(/^(You replied|Done) ·/).map((e) => e.textContent!.split(' · ')[0])).toEqual(['You replied', 'Done']);
});

it('keeps a waiting question that was read, until it is answered', async () => {
  serve(item(1, { asks }));
  await show();
  await press(row('Message 1'));
  await close();
  expect(rows()).toEqual(['m1']);
  serve(item(1, { seen: true, repliedAt: Date.now() }));
  await changed();
  expect(rows()).toEqual([]);
  expect(screen.getByText('You’re all caught up')).toBeTruthy();
});

it.each(['Reply', 'Done', 'Continue in browser'])('%s on a closed row counts as seen, so it leaves once dealt with', async (button) => {
  stub.done.mockResolvedValue({ ok: true, data: null });
  serve(item(1, { asks: { ...asks, questions: ['Sign in', 'Which day?'] }, browser: { id: 'r1', reason: 'Sign in' } }));
  await show();
  await press(screen.getByRole('button', { name: button }));
  expect(stub.seen.mock.calls).toEqual([[{ ids: ['m1'] }]]);
});

it('opens an answered message from a link, and lets it go when it is closed', async () => {
  serve(item(2), item(1, { seen: true, repliedAt: Date.now() }));
  await show('/activity?open=m1');
  expect(screen.getByRole('button', { name: 'Reply to Helper' })).toBeTruthy();
  await close();
  expect(rows()).toEqual(['m2']);
});
