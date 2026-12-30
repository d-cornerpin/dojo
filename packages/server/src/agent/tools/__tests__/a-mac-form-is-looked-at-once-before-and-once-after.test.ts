// A form on the Mac is looked at once before its first field and once after its last, however many fields it has.
// Each write is still checked by the helper, so a window that changes under the form stops it at that field.
import { expect, it } from 'vitest';
import { macWindow } from './mac-window.js';
const { mac, mode, ref, asks, acts } = await macWindow('mac-form');

const TEXTS = ['City', 'Airport', 'Hotel', 'Street', 'Region', 'Country', 'Carrier', 'Train', 'Platform', 'Gate', 'Email', 'Note', 'Password'];
/** The first fields of a twenty field form: texts, one of them hidden, boxes, a menu and an amount. */
function form(view: string, size: number) {
  const box = (name: string, near = '') => ({ ref: ref(view, name, near), checked: true });
  return [
    ...TEXTS.map((n) => ({ ref: ref(view, n), text: '7' })),
    { ref: ref(view, 'Amount'), text: '7.00' }, { ref: ref(view, 'Paper size'), option: 'A4' },
    box('Send a proof'), box('Notify me', 'Home'), box('Notify me', 'Work'), box('Automatic renewals'), box('Rush order'),
  ].slice(0, size);
}
/** What the helper was asked, a letter each: L a look at named controls, W a write, R the whole window. */
const since = (from: number) => asks().slice(from).map((q) => (q.op === 'read' ? 'R' : q.kind === 'inspect' ? 'L' : 'W')).join('');
async function filled(fields: object[]) {
  const from = asks().length, said = await mac('fill', { fields });
  return { said, asked: since(from) };
}

it.each([1, 10, 20])('a form of %i fields: one look before the first write and one after the last', async (size) => {
  const { said, asked } = await filled(form(await mac('state', { query: 'use ' }), size));
  expect(said).toContain((size > 12 ? size - 1 : size) + ' of ' + size + ' fields set and read back.');   // the hidden text is not read back
  expect(asked).toBe('L' + 'W'.repeat(size) + 'L' + 'R');
});

it('a window that changes between fields stops the form there, and nothing more is written', async () => {
  const view = await mac('state', { query: 'textbox' });
  mode('window-changes');
  const { said } = await filled(['City', 'Airport', 'Hotel'].map((n) => ({ ref: ref(view, n), text: '7' })));
  expect(acts()).toEqual(['City']);
  expect(said).toMatch(/Stopped: STALE[\s\S]*1\. textbox "City": written, and could not be read back\n2\. textbox "Airport": could not be read back\n3\. textbox "Hotel": not reached/);
});

it('a person who joins mid-form stops it there, and what was set is read back', async () => {
  const view = await mac('state', { query: 'textbox' });
  mode('joins');
  const { said } = await filled(['City', 'Airport', 'Hotel'].map((n) => ({ ref: ref(view, n), text: '7' })));
  expect(acts()).toEqual(['City']);
  expect(said).toMatch(/A person is using the Mac[\s\S]*1\. textbox "City": set and read back\n2\. [^\n]*not set, now reads ""\n3\. textbox "Hotel": not reached/);
});

it('an old control that left the window but still answers is never called set', async () => {
  const view = await mac('state', { query: 'textbox' });
  mode('rebuilt-answering');
  const { said } = await filled(['City', 'Airport'].map((n) => ({ ref: ref(view, n), text: '7' })));
  expect(said).toMatch(/^Error: 0 of 2 [\s\S]*"City": written, and could not be read back/);
});
