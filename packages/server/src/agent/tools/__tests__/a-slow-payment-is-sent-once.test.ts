import fs from 'node:fs';
import { expect, it } from 'vitest';
import { browserPages } from './browser-pages.js';

let orders = 0;
const { act, open, ref } = await browserPages({
  '/': '<form method="post" action="/pay?seconds=10"><button>Pay 40 euro</button></form>',
  '/card': '<form method="post" action="/pay?seconds=6"><label>Card <input name="card"></label><button>Pay 40 euro</button></form>',
  '/tick': '<form method="post" action="/pay?seconds=6"><label><input type="checkbox" onchange="this.form.submit()">Pay now</label></form>',
  '/choose': '<form method="post" action="/pay?seconds=6"><label>Pay with <select onchange="this.form.submit()"><option>Nothing</option><option>Card</option></select></label></form>',
  '/attach': '<form method="post" action="/pay?seconds=6"><label>Receipt <input type="file" onchange="this.form.submit()"></label></form>',
  '/pay': (req, res) => {
    orders++;
    setTimeout(() => res.end('<title>Done</title><p>Payment received</p>'), Number(req.url!.split('=')[1]) * 1000);
  },
  '/framed': '<button>Help</button><iframe srcdoc="<form method=post action=/pay?seconds=8><button>Pay 60 euro</button></form>"></iframe>',
  '/never': '<form method="post" action="/hang"><button>Pay 50 euro</button></form>',
  '/hang': () => { orders++; },
});

const receipt = process.env.HOME + '/receipt.txt';
fs.writeFileSync(receipt, 'made up');

it.each([
  ['a click', '/', 'Pay 40', { action: 'click' }],
  ['the Enter key', '/card', 'Card', { action: 'press', key: 'Enter' }],
  ['a tick box', '/tick', 'Pay now', { action: 'check', checked: true }],
  ['a dropdown', '/choose', 'Pay with', { action: 'select', option: 'Card' }],
  ['a file', '/attach', 'Receipt', { action: 'upload', path: receipt }],
])('shows the confirmation of a slow payment sent by %s in the same call', async (_name, path, words, action) => {
  orders = 0;
  const view = await act({ ...action, ref: ref(await open(path), words) });
  expect(view).toContain('Payment received');
  expect(orders).toBe(1);
}, 40_000);

it('says that a payment inside a frame is still being sent, and does not offer it again', async () => {
  orders = 0;
  const view = await act({ action: 'click', ref: ref(await open('/framed'), 'Pay 60') });
  const next = await act({ action: 'state' });
  for (const look of [view, next]) {
    expect(look).toContain('still sending');
    expect(() => ref(look, 'Pay 60'), 'no reference to press again').toThrow('No control');
    expect(ref(look, 'Help'), 'the rest of the page stays usable').toMatch(/^r\d+$/);
  }
  expect(await act({ action: 'click', name: 'Pay 60 euro' }), 'nor by its words').toContain('Still being sent');
  await expect.poll(() => act({ action: 'state' }), { timeout: 15_000 }).toContain('Payment received');
  expect(await act({ action: 'scroll', scroll_amount: 10 })).not.toContain('still sending');
  expect(orders).toBe(1);
}, 40_000);

it('says to look for a confirmation when the site never answers', async () => {
  const view = await act({ action: 'click', ref: ref(await open('/never'), 'Pay 50') });
  expect(view).toContain('Timed out. Inspect state or navigate to a new address. Check for confirmation before repeating.');
}, 60_000);
