import { expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { button, show, stub } from './helpers/room';

it('keeps the roster while the conversation scrolls independently of the composer', async () => {
  stub.roster.mockResolvedValue({ ok: true, data: [{ id: 'helper', name: 'Helper' }] });
  show();
  fireEvent.click(button(/choose agent/i));
  const row = await screen.findByRole('menuitemradio', { name: 'Helper' });
  fireEvent.scroll(screen.getByText(/History/));
  expect(document.activeElement).toBe(row);
  fireEvent.keyDown(row, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
});
