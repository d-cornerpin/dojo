// Every pop-up window hangs from ModalShell, so each one gets the same close button, and the
// caret still starts in the window's own first control.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ModalShell } from '../components/ModalShell';

describe('a pop-up window', () => {
  it('has a Close button that closes it, and focus starts in its own first field', () => {
    const onClose = vi.fn();
    render(<ModalShell onClose={onClose} label="Add contact"><input aria-label="Name" /></ModalShell>);

    expect(document.activeElement).toBe(screen.getByLabelText('Name'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('cannot be closed by its button while it must stay open', () => {
    render(<ModalShell onClose={vi.fn()} closeOnEscape={false}><p>Saving</p></ModalShell>);

    expect((screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
