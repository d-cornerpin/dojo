// Every pop-up window hangs from Dialog, so each one gets the same close button, and the
// caret still starts in the window's own first control.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Dialog } from '../components/ui';

describe('a pop-up window', () => {
  it('has a Close button that closes it, and focus starts in its own first field', () => {
    const onClose = vi.fn();
    render(<Dialog onClose={onClose} title="Add contact"><input aria-label="Name" /></Dialog>);

    expect(document.activeElement).toBe(screen.getByLabelText('Name'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('cannot be closed by its button while it must stay open', () => {
    render(<Dialog onClose={vi.fn()} title="Saving" locked><p>Saving</p></Dialog>);

    expect((screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
