import { expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { button, show, stub } from './helpers/room';

it('keeps Wordy and confirmed Reset as actions outside recent sections', () => {
  show();
  fireEvent.click(button('All sections'));
  fireEvent.click(button('Wordy'));
  expect(stub.toggle).toHaveBeenCalledOnce();
  fireEvent.click(button('All sections'));
  fireEvent.click(button('Reset'));
  expect(stub.reset).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Reset conversation?' })).getByRole('button', { name: 'Reset' }));
  expect(stub.reset).toHaveBeenCalledOnce();
  const row = within(screen.getByLabelText('Recent sections'));
  expect(row.getAllByRole('button').map(b => b.textContent)).toEqual(['Chat', 'Activity']);
});
