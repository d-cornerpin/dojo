// What an agent reads and gets done in a Mac window: every answer says what became of the control.
import { expect, it } from 'vitest';
import { fenceRanges } from '@dojo/shared';
import { macWindow } from './mac-window.js';
const { mac, mode, ref, find, acts, asks } = await macWindow('mac-service');

it('sets ten fields in one call, in the order given', async () => {
  const view = await mac('state'), names = ['Gate', 'Platform', 'Train', 'Carrier', 'Country', 'Region', 'Street', 'Hotel', 'Airport', 'City'];
  const out = await mac('fill', { fields: names.map((n, i) => ({ ref: ref(view, n), text: 'T' + i })) });
  expect(out).toContain('10 of 10 fields set and read back.');
  expect(acts()).toEqual(names);
});
it('goes on past a field the app writes in its own form, and says so', async () => {
  const out = await mac('fill', { fields: [{ ref: await find('Amount'), text: '5' }] });
  expect(out).toMatch(/changed by the app, now reads "5\.00"/);
  expect(await mac('type', { ref: await find('Amount'), text: '7' })).toMatch(/^The app changed the text\.[\s\S]*Amount" is "7\.00" now, asked for "7"/);
});
it('a field the app builds anew is not called set', async () => {
  const view = await mac('state');
  mode('rebuilt');
  expect(await mac('fill', { fields: ['Street', 'Region'].map((n) => ({ ref: ref(view, n), text: 'Elm' })) }))
    .toMatch(/^Error: 0 of 2.*did not keep this field\.[\s\S]*Street": written, and could not be read back[\s\S]*Region": not reached/);
  expect(await mac('type', { ref: await find('Street'), text: 'Oak' })).toMatch(/^Error: Sent, but the control is no longer there/);
});
it('names a field that a later one changed', async () => {
  const view = await mac('state', { query: 'r' });
  const out = await mac('fill', { fields: [{ ref: ref(view, 'Rush order'), checked: true }, { ref: ref(view, 'Paper size'), option: 'A4' }] });
  expect(out).toMatch(/^Error: 1 of 2[\s\S]*Rush order": changed by the app, now reads "not checked"/);
});
it('calls a control that is as asked already done, and presses nothing', async () => {
  expect(await mac('check', { ref: await find('Send a proof'), checked: true })).toContain('Already as asked');
  expect(acts()).toEqual([]);
});
it('calls a change the app ignored an error', async () => {
  expect(await mac('check', { ref: await find('Live preview'), checked: true })).toMatch(/^Error: It stayed as it was/);
});
it('stops a form at a dialog, and the dialog can be answered', async () => {
  mode('dialog');
  const view = await mac('state');
  const out = await mac('fill', { fields: [{ ref: ref(view, 'City'), text: 'Astoria' }, { ref: ref(view, 'Hotel'), text: 'Inn' }] });
  expect(out).toMatch(/Stopped: Sent, then a dialog opened\.[\s\S]*Hotel": not reached[\s\S]*Dialog: Which Astoria\?/);
  await mac('click', { ref: await find('Review') });
  expect(acts()).toEqual(['City', 'Review']);
});
it('a press that opens a dialog is no error', async () => {
  expect(await mac('click', { ref: await find('Save') })).toMatch(/^Pressed, and a dialog opened\.[\s\S]*Dialog: Replace the file\?/);
});
it('acts on the one of two twins that was chosen', async () => {
  await mac('check', { ref: await find('Notify me', 'Work'), checked: true });
  expect(acts()).toEqual(['WorkNotify me']);
});
it('a press without a result gives no ID to press again', async () => {
  const view = await mac('state', { query: 'Send' }), old = ref(view, 'Send');
  const out = await mac('click', { ref: old });
  expect(out).toContain('may still be working');
  expect(ref(out, 'Send')).toBe('none');
  expect(await mac('click', { ref: old })).toContain('STALE');
  expect(acts()).toEqual(['Send']);
});
it('never shows a password, and does not call a typed one an error', async () => {
  expect(await mac('state', { query: 'Password' })).not.toContain('hidden-secret');
  expect(await mac('type', { ref: await find('Password'), text: 'opensesame' })).toMatch(/^Typed\. Its text is hidden/);
  const all = await mac('state', { query: 'use type' });
  expect(await mac('fill', { fields: [{ ref: ref(all, 'City'), text: 'Oslo' }, { ref: ref(all, 'Password'), text: 'opensesame' }] }))
    .toMatch(/^1 of 2 fields set and read back\.\n[\s\S]*Password": set, its text is hidden/);
});
it('a long text is compared whole, not by the part that is shown', async () => {
  const text = 'word '.repeat(40);
  expect(await mac('type', { ref: await find('City'), text })).toContain('Set and read back.');
  expect(await mac('fill', { fields: [{ ref: await find('Hotel'), text }] })).toContain('1 of 1 fields set and read back.');
});
it('a text the app was not seen to take is not called saved, nor when it is typed again', async () => {
  mode('loose');
  expect(await mac('type', { ref: await find('Train'), text: 'PDX' })).toContain('The app may not have saved');
  expect(await mac('type', { ref: await find('Train'), text: 'PDX' })).toMatch(/shows this text already.*may not have saved/);
  mode('ok');
  expect(await mac('type', { ref: await find('Train'), text: 'LIS' })).not.toContain('may not have saved');
  expect(await mac('type', { ref: await find('Train'), text: 'LIS' })).toMatch(/^It shows this text already\. Nothing was done\.\n/);
});
it.each(['loose-dialog', 'written-then-silent'])('nor when the first try ended without that answer (%s)', async (how) => {
  mode(how);
  expect(await mac('type', { ref: await find('Train'), text: 'PDX' })).toMatch(/^Error: /);
  mode('shows-PDX');
  expect(await mac('type', { ref: await find('Train'), text: 'PDX' })).toMatch(/shows this text already.*may not have saved/);
  mode('ok');
  expect(await mac('type', { ref: await find('Train'), text: 'LIS' })).not.toContain('may not have saved');
});
it('a control takes only the action shown beside it', async () => {
  expect(await mac('type', { ref: await find('Review'), text: 'x' })).toContain('can only be clicked');
  expect(await mac('click', { ref: await find('City') })).toContain('takes text');
  expect(await mac('click', { ref: await find('Publish') })).toContain('BLOCKED');
  expect(acts()).toEqual([]);
});
it('a right click on a control is made at its middle, never as an ordinary press', async () => {
  expect(await mac('click', { ref: await find('Review'), button: 'right' })).toMatch(/^Clicked right at \(30, 12\)\. Not checked/);
  expect(acts()).toEqual(['input']);
  expect(asks().at(-1)).toMatchObject({ op: 'input', x: 30, y: 12, control: true, clicks: 1, right: true });
  await mac('click', { x: 30, y: 12 });
  expect(asks().at(-1)).toEqual({ op: 'input', id: expect.any(Number), begin: expect.any(Boolean), x: 30, y: 12, clicks: 1, right: false });   // a bare point is never checked
  await mac('scroll', { ref: await find('City'), scroll_direction: 'up', scroll_amount: 3 });
  expect(asks().at(-1)).toMatchObject({ op: 'input', x: 10, y: 12, lines: 3 });
});
it('a hand is not sent to a control that does not show', async () => {
  const r = await find('Review');
  mode('off-screen');
  expect(await mac('click', { ref: r, button: 'right' })).toMatch(/^Error: This control is not in view\. Nothing was done\. Bring it into view/);
  expect(await mac('scroll', { ref: await find('City') })).toContain('not in view');
  expect(acts()).toEqual([]);
});
it('and only with the app that was looked at by its name in front', async () => {
  await mac('click', { ref: ref(await mac('state', { app: 'Trips' }), 'Hotel'), button: 'double' });
  expect(asks().at(-1)).toMatchObject({ op: 'input', app: 'Trips', clicks: 2 });
  expect(await mac('click', { ref: ref(await mac('menu', { query: 'Review' }), 'Review'), button: 'right' })).toContain('only a plain click');
});
it('a key with a text for a control is not dropped in silence: nothing is written', async () => {
  expect(await mac('type', { ref: await find('City'), text: 'Astoria', key: 'return' })).toMatch(/^Error: A key goes to where the keyboard is.*Nothing was done/);
  expect(acts()).toEqual([]);
});
it('writes nothing on an old list, or on a control whose neighbour changed', async () => {
  const old = await find('City');
  await mac('state');
  expect(await mac('type', { ref: old, text: 'x' })).toContain('STALE');
  const now = await find('City');
  mode('reused');
  expect(await mac('type', { ref: now, text: 'x' })).toContain('CHANGED');
  expect(acts()).toEqual([]);
});
it('the words of an app stay in one marked part, those of the Dojo outside it', async () => {
  mode('page');
  const out = await mac('type', { ref: await find('Email'), text: 'a@example.com' });
  const [mark, ...more] = fenceRanges(out);
  expect(more).toEqual([]);
  expect(out.slice(mark.start, mark.end)).toMatch(/Last act: textbox "Email" is "a@example\.com" now, was ""[\s\S]*turn on sharing/);
  expect(out.slice(0, mark.start) + out.slice(mark.end)).toMatch(/^Set and read back\.[\s\S]*cannot be listed here/);
});
it('after open, the list is that of the app that was asked for', async () => {
  await mac('open', { app: 'Notes' });
  expect(asks().at(-1)).toMatchObject({ op: 'read', app: 'Notes' });
  mode('closed');
  expect(await mac('open', { app: 'Notes' })).toMatch(/^Opened\. Its window could not be read yet/);
  mode('no-app');
  expect(await mac('open', { app: 'Nots' })).toMatch(/^Error: This Mac has no app of that name/);
});
it('after a menu command the window is shown again, not the menu', async () => {
  await mac('click', { ref: ref(await mac('menu', { app: 'Trips', query: 'Review' }), 'Review') });
  expect(asks().filter((q) => q.op === 'read').map((q) => q.menu ?? false)).toEqual([true, false]);
  expect(asks().at(-1)).toMatchObject({ app: 'Trips' });
});
it.each([
  ['a page whose controls cannot be listed', 'page', /its controls cannot be listed here.*web_browse/],
  ['an app that is frozen', 'frozen', /^Error: The app did not answer in time/],
  ['an app without a window', 'closed', /^Error: No window\. .*a small menu of macOS may be in front\. Use state with the name of the app/],
])('says so of %s', async (_what, how, says) => {
  mode(how);
  expect(await mac('state')).toMatch(says);
});
it('says that a menu inside a page is out of reach', async () => {
  const size = await find('Paper size');
  mode('page-menu');
  expect(await mac('select', { ref: size, option: 'A4' })).toMatch(/^Error: This pop-up menu is inside a web page/);
});
it.each([
  [{ action: 'tap' }, /action is one of state, menu/],
  [{ action: 'click' }, /click needs a ref, or both x and y/],
  [{ action: 'click', x: 4 }, /click needs a ref, or both x and y/],
  [{ action: 'type', text: '' }, /type needs text/],
  [{ action: 'check', ref: 'r1' }, /check needs checked/],
  [{ action: 'click', ref: 'Review' }, /STALE/],
  [{ action: 'fill', fields: [{ ref: 'r1' }] }, /Step 1: Give each a ref and exactly one/],
])('%o gets an answer that says what is wrong', async (args, says) => {
  await mac('state');
  expect(await mac(args.action, args)).toMatch(says);
});
