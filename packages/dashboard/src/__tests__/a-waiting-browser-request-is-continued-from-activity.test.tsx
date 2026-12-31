import { expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { ToastProvider } from '../hooks/useToast';
import { FakeRfb } from './helpers/fake-rfb';
import { item, press, row, serve, show, stub } from './helpers/activity';
import { ScreenShareViewer } from '../components/ScreenShareViewer';   // after the helper, whose mocks it loads

vi.mock('@novnc/novnc/core/rfb.js', async () => ({ default: (await import('./helpers/fake-rfb')).FakeRfb }));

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
  serve(item(1, { asks: { questions: ['Finish the sign-in'], channel: 'dashboard' }, mac: { live: false } }), item(2, { asks: { questions: ['Which day?', 'Sign in'], channel: 'dashboard' }, mac: { live: true } }));
  await show();
  expect(screen.getAllByRole('button', { name: 'Done' })).toHaveLength(1);   // of the other question alone
  await press(screen.getAllByRole('button', { name: 'Return to agent' })[1]);
  expect([stub.back.mock.calls, stub.done.mock.calls]).toEqual([[['m1']], []]);
});

it('opens the live view of the Mac from its hand-over, closed and open, and leaves the hand-over standing', async () => {
  serve(item(1, { asks: { questions: ['Finish the sign-in'], channel: 'dashboard' }, mac: { live: true } }));
  await show();
  await press(await screen.findByRole('button', { name: 'Open the Mac' }));
  await press(row('Message 1'));
  await press(await screen.findByRole('button', { name: 'Open the Mac' }));
  expect(stub.dock.mock.calls).toEqual(Array(2).fill([{ kind: 'screen' }]));
  expect([stub.back.mock.calls, stub.done.mock.calls]).toEqual([[], []]);
  expect(screen.getByRole('button', { name: 'Return to agent' })).toBeTruthy();
  expect(screen.queryByText(/turn on Screen Sharing/)).toBeNull();
});

it('says where to turn Screen Sharing on instead of a button that would open nothing', async () => {
  serve(item(1, { asks: { questions: ['Finish the sign-in'], channel: 'dashboard' }, mac: { live: false } }));
  await show();
  const where = await screen.findByRole('link', { name: 'Settings, Integrations' });
  expect(where.getAttribute('href')).toBe('/settings?tab=integrations');
  expect(where.parentElement!.textContent).toBe('To open this Mac here, turn on Screen Sharing in Settings, Integrations.');
  expect(screen.queryByRole('button', { name: 'Open the Mac' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Return to agent' })).toBeTruthy();
});

it('Return to agent puts the live view back to viewing only, so his pointer over it is no hand on the Mac', async () => {
  serve(item(1, { asks: { questions: ['Finish the sign-in'], channel: 'dashboard' }, mac: { live: true } }));
  stub.back.mockResolvedValue({ ok: true, data: null });
  await show();
  await act(async () => { render(<ToastProvider><ScreenShareViewer /></ToastProvider>); });
  await act(async () => FakeRfb.last.fire('connect'));
  await press(screen.getByRole('button', { name: 'Take control' }));
  expect(FakeRfb.last.viewOnly).toBe(false);
  await press(screen.getAllByRole('button', { name: 'Return to agent' })[0]);   // the message's; the view has its own
  expect([FakeRfb.last.viewOnly, FakeRfb.last.disconnected]).toEqual([true, false]);
  await press(screen.getByRole('button', { name: 'Take control' }));   // his again when he asks for it
  expect(FakeRfb.last.viewOnly).toBe(false);
});
