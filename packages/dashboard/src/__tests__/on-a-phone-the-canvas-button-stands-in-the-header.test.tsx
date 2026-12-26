import { expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { show, stub } from './helpers/room';

it.each(['/', '/files'])('holds the one recall button in the header at %s', path => {
  (window as unknown as { happyDOM: { setViewport: (v: object) => void } }).happyDOM.setViewport({ width: 390, height: 500 });
  stub.collapsed = true;
  show(path);
  const recall = screen.getByRole('button', { name: 'Re-open canvas: Minutes' });
  expect(recall.parentElement?.tagName).toBe('HEADER');
  expect(recall.parentElement?.lastElementChild).toBe(recall);
  fireEvent.click(recall);
  expect(stub.reopen).toHaveBeenCalledOnce();
});
