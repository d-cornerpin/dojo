import { expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { changed, item, press, rows, serve, show } from './helpers/activity';

const four = (more = {}) => [item(4), item(3), item(2, more), item(1, more)];
const marked = () => screen.getAllByRole('article').filter((a) => !a.querySelector('.newdot')).map((a) => a.id);

it('shows what was seen and answered on another device on the older rows too', async () => {
  serve(...four());
  await show();
  await press(screen.getByRole('tab', { name: 'All' }));
  await press(screen.getByRole('button', { name: 'Older messages' }));
  serve(...four({ seen: true, repliedAt: Date.now() }));
  await changed();
  expect(marked()).toEqual(['activity-m2', 'activity-m1']);
  expect(screen.getAllByText(/You replied/)).toHaveLength(2);
  await press(screen.getByRole('tab', { name: /Open/ }));
  serve(item(4), item(3, { seen: true }));
  await changed();
  expect(rows()).toEqual(['m4']);
});

it('reaches a linked row beyond the loaded page, which keeps its place when the older ones load', async () => {
  serve(...four(), item(0));
  await show('/activity?open=m1');
  serve(...four({ repliedAt: Date.now() }), item(0));
  await changed();
  expect(screen.getAllByText(/You replied/)).toHaveLength(1);
  await press(screen.getByRole('button', { name: 'Older messages' }));
  expect(rows()).toEqual(['m4', 'm3', 'm2', 'm1']);
});
