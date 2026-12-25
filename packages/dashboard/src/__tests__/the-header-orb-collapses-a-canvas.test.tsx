import { expect, it } from 'vitest';
import { fireEvent } from '@testing-library/react';
import { button, menu, show, stub } from './helpers/room';

it('collapses a dock without changing the agent or opening a menu', () => {
  stub.dock = true;
  show();
  fireEvent.click(button('Back to Helper'));
  expect(stub.close).toHaveBeenCalledOnce();
  expect(stub.select).not.toHaveBeenCalled();
  expect(button('All sections').getAttribute('aria-expanded')).toBe('false');
});
