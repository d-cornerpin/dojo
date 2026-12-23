import { afterEach, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Menu } from '..';

afterEach(() => vi.restoreAllMocks());

it('closes an open menu when the window changes size', () => {
  // A browser refuses anything but a node here; the test page's own version lets it pass.
  const contains = Node.prototype.contains;
  vi.spyOn(Node.prototype, 'contains').mockImplementation(function (this: Node, other) {
    if (other && !(other instanceof Node)) throw new TypeError('not a Node');
    return contains.call(this, other);
  });
  render(<Menu label="More" items={[{ label: 'Edit', onPick: () => {} }]} />);
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  expect(screen.getByRole('menu')).toBeTruthy();

  fireEvent(window, new Event('resize'));

  expect(screen.queryByRole('menu')).toBeNull();
});
