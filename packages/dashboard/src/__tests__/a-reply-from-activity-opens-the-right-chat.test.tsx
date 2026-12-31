import { expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { item, press, serve, show, stub } from './helpers/activity';

it.each([
  ['a working helper', {}, 'Reply to Helper', expect.objectContaining({ id: 'helper', name: 'Helper' })],
  ['a helper that is gone', { agentEnded: true }, 'Ask Desk about this', null],
  ['the main agent', { agentId: 'main', agentName: 'Desk' }, 'Reply to Desk', null],
])('answers %s', async (_who, more, button, chosen) => {
  serve(item(1, more));
  await show();
  await press(await screen.findByRole('button', { name: /Message 1/ }));
  expect(!!screen.queryByText('Helper has finished and is gone')).toBe(button.startsWith('Ask'));
  await waitFor(() => expect(document.querySelector('.newdot')).toBeNull());   // the read is on the page
  await press(screen.getByRole('button', { name: button }));
  expect(stub.select).toHaveBeenCalledWith(chosen);
  expect(screen.getByTestId('where').textContent).toBe('/');
});
