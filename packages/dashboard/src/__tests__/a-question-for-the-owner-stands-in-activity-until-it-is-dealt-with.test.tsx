import { expect, it } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { changed, item, press, serve, show, stub } from './helpers/activity';

it('says where it was asked, and leaves with Done', async () => {
  serve(item(2, { asks: { questions: ['Does Tuesday suit you?'], channel: 'imessage' } }), item(1));
  stub.done.mockImplementation(async () => { serve(item(1)); return { ok: true, data: null }; });
  await show();
  expect(await screen.findByText('Asked by iMessage: Does Tuesday suit you?')).toBeTruthy();
  await press(screen.getByRole('button', { name: 'Done' }));
  expect(stub.done).toHaveBeenCalledWith('m2');
  await waitFor(() => expect(stub.seen).toHaveBeenCalled());
  await act(async () => { await stub.seen.mock.results[0].value; });   // Done's own mark is answered
  await changed();
  await waitFor(() => expect(screen.queryByText(/Message 2/)).toBeNull());
  expect(screen.getByText('Message 1')).toBeTruthy();
});

it('answers from the closed row', async () => {
  serve(item(1, { asks: { questions: ['Message 1'], channel: 'dashboard' } }));
  await show();
  expect(await screen.findByText('Waiting for your reply')).toBeTruthy();
  await press(screen.getByRole('button', { name: 'Reply' }));
  expect(stub.reply).toHaveBeenCalledWith('helper', expect.objectContaining({ id: 'm1' }));
  await waitFor(() => expect(document.querySelector('.newdot')).toBeNull());   // the mark it made is on the page
});

it('shows an answer that became a question once', async () => {
  serve(item(1, { text: '**Two roofs** fit:\n\n- the red one', asks: { questions: ['Two roofs fit: • the red one'], channel: 'imessage' } }));
  await show();
  expect(await screen.findAllByText(/Two roofs/)).toHaveLength(1);
  expect(screen.getByText('Waiting for your reply · iMessage')).toBeTruthy();
});

it('a question beside a browser request has its own Done, and all the words are told', async () => {
  serve(item(1, { asks: { questions: ['Please sign in.', 'Which bank?'], channel: 'dashboard' }, browser: { id: 'r1', reason: 'Please sign in.' } }));
  await show();
  expect(await screen.findByText('Waits for you: Please sign in. · Which bank?')).toBeTruthy();
  stub.done.mockResolvedValue({ ok: true, data: null });
  await press(screen.getByRole('button', { name: 'Continue in browser' }));
  expect(stub.dock).toHaveBeenCalledWith({ kind: 'browser', agentId: 'helper', request: 'r1' });
  await waitFor(() => expect(document.querySelector('.newdot')).toBeNull());
  await press(screen.getByRole('button', { name: 'Done' }));
  expect(stub.done).toHaveBeenCalledWith('m1');
});
