import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Select } from '..';

describe('a pulldown with many choices', () => {
  it('narrows to what is typed, and Enter takes the first match', () => {
    render(<Select aria-label="Model" defaultValue="1">{Array.from({ length: 12 }, (_, i) => <option key={i} value={i}>{`Model ${i}`}</option>)}</Select>);
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'model 11' } });

    expect(screen.getByRole('listbox').querySelectorAll('[role=option]')).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' });
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('11');
  });
});
