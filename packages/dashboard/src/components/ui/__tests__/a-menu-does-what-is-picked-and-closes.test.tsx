import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Menu } from '..';

describe('the menu', () => {
  it('does what is picked, closes, and leaves the card around it alone', () => {
    const onEdit = vi.fn();
    const onCard = vi.fn();
    render(<div onClick={onCard}><Menu label="More" items={[{ label: 'Edit', onPick: onEdit }]} /></div>);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onCard).not.toHaveBeenCalled();
  });
});
