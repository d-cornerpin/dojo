import { expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { item, press, row, serve, show, stub } from './helpers/activity';

it('opens the waiting page from the closed message and from the open one', async () => {
  serve(item(1), item(2, { agentId: 'main', asks: { questions: ['Sign in'], channel: 'dashboard' }, browser: { id: 'ask-1', reason: 'Sign in' } }));
  await show();
  await screen.findByRole('button', { name: 'Continue in browser' });
  const go = () => screen.getByRole('button', { name: 'Continue in browser' });   // one only: message 1 asks nothing
  await press(go());
  await press(row('Message 2'));
  await press(await screen.findByRole('button', { name: 'Continue in browser' }));
  expect(stub.dock.mock.calls).toEqual(Array(2).fill([{ kind: 'browser', agentId: 'main', request: 'ask-1' }]));
});

it('gives the Mac back from the message that handed it over, and shows no Done for it', async () => {
  stub.back.mockResolvedValue({ ok: true, data: null });
  serve(item(1, { asks: { questions: ['Finish the sign-in'], channel: 'dashboard' }, mac: true }), item(2, { asks: { questions: ['Which day?', 'Sign in'], channel: 'dashboard' }, mac: true }));
  await show();
  expect(screen.getAllByRole('button', { name: 'Done' })).toHaveLength(1);   // of the other question alone
  await press(screen.getAllByRole('button', { name: 'Return to agent' })[1]);
  expect([stub.back.mock.calls, stub.done.mock.calls]).toEqual([[['m1']], []]);
});
