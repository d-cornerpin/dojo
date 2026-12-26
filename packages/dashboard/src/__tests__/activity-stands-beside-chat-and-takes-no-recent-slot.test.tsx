import { expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { button, menu, show } from './helpers/room';

const row = () => within(screen.getByRole('navigation', { name: 'Recent sections' })).getAllByRole('button').map(b => b.textContent);
const go = (label: string) => {
  fireEvent.click(button('All sections'));
  fireEvent.click(within(menu()).getByRole('button', { name: label }));
};

it('keeps Chat and Activity first, then up to three recents, and never lists Activity twice', () => {
  show();
  expect(row()).toEqual(['Chat', 'Activity']);
  go('Vault');
  go('Activity');
  expect(screen.getByText('/activity')).toBeTruthy();
  expect(row()).toEqual(['Chat', 'Activity', 'Vault']);
  expect(within(screen.getByRole('navigation', { name: 'Recent sections' })).getByRole('button', { name: 'Activity' }).getAttribute('aria-current')).toBe('page');
  go('Files');
  go('Tracker');
  go('Ledger');
  expect(row()).toEqual(['Chat', 'Activity', 'Ledger', 'Files', 'Tracker']);
});
