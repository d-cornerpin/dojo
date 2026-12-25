import { expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { button, show, stub } from './helpers/room';

it('recalls the collapsed canvas from the composer and leaves the draft intact', () => {
  stub.collapsed = true;
  show();
  const field = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: 'Continue the minutes' } });
  fireEvent.click(button('Re-open canvas: Minutes'));
  expect(stub.reopen).toHaveBeenCalledOnce();
  expect(field.value).toBe('Continue the minutes');
});

it('recalls it beside an open page, and the page stays', () => {
  stub.collapsed = true;
  const { container } = show('/files');
  fireEvent.click(within(container.querySelector<HTMLElement>('.dojo3-panel')!).getByRole('button', { name: 'Re-open canvas: Minutes' }));
  expect(stub.reopen).toHaveBeenCalledOnce();
  expect(screen.getByText('/files')).toBeTruthy();
});
