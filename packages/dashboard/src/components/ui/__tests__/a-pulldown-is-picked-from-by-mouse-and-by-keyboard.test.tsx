import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { Select } from '..';

const Fruit = ({ onPick }: { onPick: (v: string) => void }) => {
  const [value, setValue] = useState('apple');
  return (
    <Select aria-label="Fruit" value={value} onChange={(e) => { setValue(e.target.value); onPick(e.target.value); }}>
      <option value="apple">Apple</option>
      <option value="pear">Pear</option>
      <option value="plum" disabled>Plum</option>
    </Select>
  );
};
const field = () => screen.getByRole('combobox', { name: 'Fruit' }) as HTMLSelectElement;

describe('the pulldown', () => {
  it('opens its list on a click, and a choice reaches the form as a change', () => {
    const onPick = vi.fn();
    render(<Fruit onPick={onPick} />);
    fireEvent(field(), new MouseEvent('pointerdown', { bubbles: true }));
    fireEvent.mouseDown(field());
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: 'Pear' }));

    expect(onPick).toHaveBeenCalledWith('pear');
    expect(field().value).toBe('pear');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('opens with an arrow, walks past what is off, and Escape closes it without a change', () => {
    const onPick = vi.fn();
    render(<Fruit onPick={onPick} />);
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    const list = screen.getByRole('listbox');
    expect(document.activeElement?.textContent).toBe('Apple');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe('Apple');

    fireEvent.keyDown(list, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
  });
});
