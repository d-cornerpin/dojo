// A choice acts at once, so an arrow key only moves along the row; Enter or Space chooses.
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Choice } from '..';

it('moves the focus and chooses nothing', () => {
  const chosen = vi.fn();
  render(<Choice value="stable" options={[{ v: 'stable', l: 'Stable' }, { v: 'preflight', l: 'Preflight' }]} onChange={chosen} />);
  screen.getByText('Stable').focus();
  fireEvent.keyDown(screen.getByText('Stable'), { key: 'ArrowRight' });
  expect(document.activeElement).toBe(screen.getByText('Preflight'));
  expect(chosen).not.toHaveBeenCalled();
});
