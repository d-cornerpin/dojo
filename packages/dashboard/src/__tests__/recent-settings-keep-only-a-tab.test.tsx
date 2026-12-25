import { expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { button, show } from './helpers/room';

it('recalls a validated settings tab without storing its query or a section', () => {
  show('/settings?tab=platform&section=secret');
  fireEvent.click(button('Back to Helper'));
  fireEvent.click(button('Settings'));
  expect(screen.getByText('/settings?tab=platform')).toBeTruthy();
  expect(sessionStorage.getItem('dojo:recent:v1')).toBe('[{"id":"/settings","seen":1}]');
});
