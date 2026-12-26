import { expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { button, menu, show, stub } from './helpers/room';

it('shows how many are new on the tab and the menu entry, and a dot on the menu button', async () => {
  stub.summary.mockResolvedValue({ ok: true, data: { unread: 3, welcome: [], through: null } });
  show();
  const tabs = within(screen.getByRole('navigation', { name: 'Recent sections' }));
  expect(await tabs.findByRole('button', { name: 'Activity 3 new' })).toBeTruthy();
  expect(button('All sections').querySelector('.newdot')).toBeTruthy();
  fireEvent.click(button('All sections'));
  expect(within(menu()).getByRole('button', { name: 'Activity 3 new' })).toBeTruthy();
});
