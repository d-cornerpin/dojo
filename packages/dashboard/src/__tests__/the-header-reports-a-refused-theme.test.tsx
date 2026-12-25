import { expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { button, show, stub } from './helpers/room';

it('uses the real theme save and presents a refusal', async () => {
  stub.save.mockResolvedValueOnce({ ok: false, error: 'Storage unavailable' });
  show();
  fireEvent.click(button('Switch to Daylight'));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(stub.save).toHaveBeenCalledWith('theme', 'daylight');
  expect(document.documentElement.dataset.theme).toBe('midnight');
});
