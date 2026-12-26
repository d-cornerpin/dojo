import { expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { button, show, stub } from './helpers/room';

it('keeps the agent on a failed read and returns to the primary by clearing the selection', async () => {
  stub.roster.mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true, data: [] });
  show();
  fireEvent.click(button(/choose agent/i));
  fireEvent.click(await screen.findByRole('menuitem', { name: /Retry/ }));
  expect(stub.select).not.toHaveBeenCalled();
  expect(stub.roster).toHaveBeenCalledTimes(2);
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Desk' }));
  expect(stub.select).toHaveBeenCalledWith(null);
});
