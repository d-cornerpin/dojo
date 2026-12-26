import { expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { button, show, stub } from './helpers/room';

it('leaves through the trainer route and never closes just the Mat', () => {
  stub.training = true;
  show('/techniques/new');
  expect(document.querySelector('[aria-label$="choose agent"]')).toBeNull();
  expect(button('Leave training')).toBeTruthy();
  fireEvent.click(button('Back to Helper'));
  expect(screen.getByText('History /')).toBeTruthy();
  expect(stub.close).not.toHaveBeenCalled();
  expect(stub.select).not.toHaveBeenCalled();
});
