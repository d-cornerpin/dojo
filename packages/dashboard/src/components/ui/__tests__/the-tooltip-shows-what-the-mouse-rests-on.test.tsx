import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Tip } from '..';

describe('the tooltip', () => {
  it('says the words of what the mouse rests on, and goes when it leaves', () => {
    render(<><Tip /><button type="button" data-tip="Copies the link">Copy</button><p>Elsewhere</p></>);
    fireEvent(screen.getByRole('button'), new MouseEvent('pointerover', { bubbles: true }));
    expect(screen.getByRole('tooltip').textContent).toBe('Copies the link');

    fireEvent(screen.getByText('Elsewhere'), new MouseEvent('pointerover', { bubbles: true }));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});
