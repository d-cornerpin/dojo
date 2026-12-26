import { expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { button, menu, show, stub } from './helpers/room';

it('reuses all eleven controls and keeps the draft when returning to a helper', () => {
  const { container } = show();
  const prompt = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(prompt, { target: { value: 'Save this draft' } });
  fireEvent.click(button('Dojo menu'));
  const controls = within(menu()).getAllByRole('button');
  expect(controls.map(b => b.textContent)).toEqual([
    'Activity', 'Agents', 'Vault', 'Techniques', 'Tracker', 'Files', 'Ledger', 'Vitals', 'Settings', 'Wordy', 'Reset',
  ]);
  expect(document.activeElement).toBe(controls[0]);
  fireEvent.click(button('Settings'));
  expect(container.querySelector('#room-nav')?.hasAttribute('inert')).toBe(true);
  fireEvent.click(button('Back to Helper'));
  expect(screen.queryByText('/settings')).toBeNull();
  expect(stub.select).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox')).toBe(prompt);
  expect(prompt.value).toEqual('Save this draft');
  fireEvent.click(screen.getByRole('button', { name: /Back to Desk/ }));
  expect(stub.select).toHaveBeenCalledWith(null);
});
