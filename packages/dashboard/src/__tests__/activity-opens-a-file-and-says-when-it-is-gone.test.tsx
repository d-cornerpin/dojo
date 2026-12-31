import { expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { item, press, serve, show, stub } from './helpers/activity';

it('opens a file in the canvas and offers nothing to press for a missing one', async () => {
  serve(item(1, { files: [
    { name: 'Plan.md', url: '/api/upload/download/f1', path: '/files/Plan.md', missing: false },
    { name: 'Old.csv', url: '/api/upload/download/f2', path: '/files/Old.csv', missing: true },
  ] }));
  await show();
  await press(await screen.findByRole('button', { name: /Message 1/ }));
  await press(await screen.findByRole('button', { name: 'Open Plan.md' }));
  expect(stub.dock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'canvas', title: 'Plan.md', path: '/files/Plan.md' }));
  expect(screen.queryByRole('button', { name: /Old\.csv/ })).toBeNull();
  expect(screen.getByText('This file is no longer available.')).toBeTruthy();
});

it('names a message without words by its file', async () => {
  serve(item(1, { text: '', files: [{ name: 'Harbor.mp4', url: '/x', path: '/files/Harbor.mp4', missing: false }] }));
  await show();
  await press(await screen.findByRole('button', { name: /Harbor.mp4/ }));
  expect(await screen.findByRole('button', { name: 'Open Harbor.mp4' })).toBeTruthy();
});
