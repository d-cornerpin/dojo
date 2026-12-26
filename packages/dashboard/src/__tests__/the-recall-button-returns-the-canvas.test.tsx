import { expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { show, stub } from './helpers/room';

it.each(['/', '/files'])('recalls the collapsed canvas from the one button, last in the header, at %s', path => {
  stub.collapsed = true;
  show(path);
  const field = screen.queryByRole('textbox') as HTMLTextAreaElement | null;
  if (field) fireEvent.change(field, { target: { value: 'Continue the minutes' } });
  const recall = screen.getByRole('button', { name: 'Re-open canvas: Minutes' });
  expect(recall.parentElement?.tagName).toBe('HEADER');
  expect(recall.parentElement?.lastElementChild).toBe(recall);
  fireEvent.click(recall);
  expect(stub.reopen).toHaveBeenCalledOnce();
  if (field) expect(field.value).toBe('Continue the minutes');
});
