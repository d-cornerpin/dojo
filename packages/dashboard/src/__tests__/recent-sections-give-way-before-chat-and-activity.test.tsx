import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { button, menu, show } from './helpers/room';

// A header as wide as `width`, its menu key ending at 100 and its shade button starting 100 from the right; each tab is 80.
function lay(width: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const box = (left: number, right: number) => ({ left, right, width: right - left }) as DOMRect;
    if (this.classList.contains('room-head')) return box(0, width);
    if (['room-menu-key', 'room-word', 'room-agent'].some(c => this.classList.contains(c))) return box(0, 100);
    return box(width - 100, width - 60);
  });
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return Array.from(this.children).filter(c => !(c as HTMLElement).hidden).length * 80;
  });
}
afterEach(() => vi.restoreAllMocks());

const go = (label: string) => {
  fireEvent.click(button('All sections'));
  fireEvent.click(within(menu()).getByRole('button', { name: label }));
};
const shown = () => Array.from(screen.getByLabelText('Recent sections').children)
  .filter(b => !(b as HTMLElement).hidden).map(b => b.textContent);
const folded = () => document.querySelector('.room-head')!.hasAttribute('data-fold');

it('drops the longest unvisited recent first, and folds the row only when Chat and Activity do not fit', () => {
  lay(700);
  show();
  go('Vault');
  go('Files');
  go('Tracker');
  expect(shown()).toEqual(['Chat', 'Activity', 'Vault', 'Files', 'Tracker']);
  lay(550);
  go('Ledger');
  expect(shown()).toEqual(['Chat', 'Activity', 'Ledger', 'Tracker']);
  expect(folded()).toBe(false);
  lay(350);
  go('Vitals');
  expect(shown()).toEqual(['Chat', 'Activity']);
  expect(folded()).toBe(true);
});
