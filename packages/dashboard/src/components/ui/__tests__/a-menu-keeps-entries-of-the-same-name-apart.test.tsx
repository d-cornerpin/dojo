import { it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Menu } from '..';

it('shows every entry once while the list changes, and picks the one that was clicked', () => {
  const first = vi.fn();
  const second = vi.fn();
  const party = [{ label: 'Party', onPick: first }, { label: 'Party', onPick: second }];
  const { rerender } = render(<Menu label="Project" items={party} />);
  fireEvent.click(screen.getByRole('button', { name: 'Project' }));
  rerender(<Menu label="Project" items={[{ label: 'All', onPick: () => {} }, ...party]} />);

  const names = screen.getAllByRole('menuitem').map((e) => e.textContent);
  expect(names).toEqual(['All', 'Party', 'Party']);
  fireEvent.click(screen.getAllByRole('menuitem')[2]);
  expect(second).toHaveBeenCalledTimes(1);
  expect(first).not.toHaveBeenCalled();
});
