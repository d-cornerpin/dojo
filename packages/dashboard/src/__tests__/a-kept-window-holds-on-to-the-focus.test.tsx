// Cancel of the question returns to the field last typed in; when that field cannot take the focus, the window keeps it.

import { it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Dialog } from '../components/ui';

it('keeps the focus inside when the field typed in cannot take it', () => {
  render(<Dialog title="Import" onClose={() => {}}><input aria-label="File" /></Dialog>);
  const field = screen.getByLabelText('File') as HTMLInputElement;
  fireEvent.change(field, { target: { value: 'x' } });
  field.disabled = true;
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(document.activeElement).toBe(screen.getByRole('dialog'));
});
