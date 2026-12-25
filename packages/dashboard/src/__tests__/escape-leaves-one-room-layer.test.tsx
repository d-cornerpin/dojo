import { expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { button, menu, show } from './helpers/room';

it('closes one layer per Escape and returns focus to its opener', () => {
  show('/settings');
  const toggle = button('All sections');
  fireEvent.click(toggle);
  expect(within(menu()).getAllByRole('button')).toHaveLength(10);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.getByText('/settings')).toBeTruthy();
  expect(document.activeElement).toBe(toggle);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByText('/settings')).toBeNull();
});
