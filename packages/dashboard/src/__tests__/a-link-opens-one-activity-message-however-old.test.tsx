import { expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { item, rows, serve, show } from './helpers/activity';

it('holds and opens the linked message, and Escape closes it before the page', async () => {
  serve(item(4), item(3), item(2), item(1));
  await show('/activity?open=m1');
  expect(rows()).toContain('m1');
  expect(screen.getByRole('button', { name: 'Reply to Helper' })).toBeTruthy();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  expect(screen.queryByRole('button', { name: 'Reply to Helper' })).toBeNull();
  expect(screen.getByTestId('where').textContent).toBe('/activity');
});
