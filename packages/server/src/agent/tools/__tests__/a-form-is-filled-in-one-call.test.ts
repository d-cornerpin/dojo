// One call fills a form: every target is checked first, nothing is undone, and each field is named with what became of it.
import { expect, it, vi } from 'vitest';
import { browserPages } from './browser-pages.js';
import { MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const pages: Record<string, string> = {};
const { act, open, page, ref } = await browserPages(pages);
const show = (body: string) => { pages['/'] = body; return open('/'); };
const fill = (fields: unknown) => act({ action: 'fill', fields });
const value = (id: string) => page().locator('#' + id).inputValue();
const TRIP = '<label>City <input id=a></label><label>Hotel <input id=b></label><label>Notes <textarea id=c></textarea></label>'
  + '<label>Breakfast <input id=d type=checkbox></label><label>Room <select id=e><option>Single</option><option>Double</option></select></label><button>Book</button>';

it('sets text, a checkbox and a choice, and names each field', async () => {
  const v = await show(TRIP), at = (words: string) => ref(v, words);
  // Blank keys, a bare number and a bracketed ID are how weaker models write it.
  const out = await fill([{ ref: at('"City"'), text: 'Rome', checked: null, option: '' }, { ref: '[' + at('"Hotel"') + ']', text: 'Astor' },
    { ref: at('"Notes"').slice(1), text: 'Late arrival' }, { ref: at('"Breakfast"'), checked: 'yes' }, { ref: at('"Room"'), text: '', option: 'Double' }]);
  expect(out).toContain('5 of 5 fields set and read back.');
  expect(out).toMatch(/1\. textbox "City": set and read back/);
  expect([await value('a'), await value('b'), await value('c'), await page().locator('#d').isChecked(), await value('e')]).toEqual(['Rome', 'Astor', 'Late arrival', true, 'Double']);
  expect(await fill([{ ref: ref(out, '"City"'), text: '' }])).toContain('1 of 1');
  expect(await value('a')).toBe('');
}, 30000);

it('writes nothing when one target is wrong, and the IDs stay good for the corrected call', async () => {
  const v = await show(TRIP), city = { ref: ref(v, '"City"'), text: 'Rome' }, hotel = ref(v, '"Hotel"');
  const wrong: [object, RegExp][] = [
    [city, /Step 2: Use each control only once/], [{ ref: 'r1', text: 'x' }, /Step 2: STALE/],
    [{ ref: hotel, checked: true }, /Step 2: .*takes text/s], [{ ref: ref(v, '"Room"'), option: 'Suite' }, /Step 2: .*Single \| Double/s],
    [{ ref: ref(v, '"Book"'), text: 'x' }, /Step 2: .*cannot be filled/s], [{ ref: hotel, text: 'x', click: true }, /Step 2: .*no clicks/],
    [{ ref: hotel, text: 'x', option: 'y' }, /Step 2: .*exactly one/],
  ];
  for (const [bad, words] of wrong) {
    const out = await fill([city, bad]);
    expect(out).toMatch(words);
    expect(out).toContain('Nothing was done.');
  }
  expect(await fill([])).toContain('1 to 20');
  expect(await fill(Array(21).fill(city))).toContain('1 to 20');
  expect(await value('a')).toBe('');
  expect(await fill([city, { ref: hotel, text: 'Astor' }])).toContain('2 of 2');
}, 30000);

it.each(['oninput', 'onblur'])('goes on past a field that formats itself %s, and shows what it reads now', async (when) => {
  const v = await show(`<label>Phone <input id=a ${when}="this.value='(555) 010-9999'"></label><label>City <input id=b></label>`);
  const out = await fill([{ ref: ref(v, 'Phone'), text: '5550109999' }, { ref: ref(v, 'City'), text: 'Rome' }]);
  expect(out).not.toContain('Error');
  expect(out).toContain('1 of 2 fields set and read back. Check what the page changed.');
  expect(out).toContain('1. textbox "Phone": changed by the page, now reads "(555) 010-9999"');
  expect(await value('b')).toBe('Rome');
}, 20000);

it('is not stopped by a progress line that counts along beside the fields', async () => {
  const v = await show('<div role=group aria-label=Trip><p id=n>0 of 2 done</p><label>City <input id=a oninput="n.textContent=\'1 of 2 done\'"></label><label>Hotel <input id=b></label></div>');
  expect(await fill([{ ref: ref(v, '"City"'), text: 'Rome' }, { ref: ref(v, '"Hotel"'), text: 'Astor' }])).toContain('2 of 2');
  expect(await value('b')).toBe('Astor');
}, 20000);

it.each([
  ['a dialog opens beside a hidden one', "d.style.display='block'", /Stopped: A dialog opened/, 'set and read back'],
  ['the site asks a question', "confirm('Sure?')", /Stopped: A dialog opened/, 'set and read back'],
  ['the page empties the field', "this.value=''", /Stopped: The page did not keep/, 'changed by the page, now reads ""'],
  ['the page builds the field anew, empty', "this.replaceWith(Object.assign(document.createElement('input'),{ariaLabel:'City'}))", /Stopped: The page changed/, 'written, and could not be read back'],
  ['the next field becomes another one', "h.setAttribute('aria-label','Card number')", /Stopped: STALE/, 'set and read back'],
])('stops when %s, and says what was set and what was not reached', async (_, script, why, first) => {
  const v = await show(`<div role=dialog style="display:none">old</div><label>City <input id=a oninput="${script}"></label><input id=h aria-label=Hotel><div role=dialog id=d style="display:none">Which Rome?</div>`);
  const out = await fill([{ ref: ref(v, 'City'), text: 'Rome' }, { ref: ref(v, 'Hotel'), text: 'Astor' }]);
  expect(out).toMatch(/^Error/);
  expect(out).toMatch(why);
  expect(out).toContain('What was set stays set.');
  expect(out).toContain('1. textbox "City": ' + first);
  expect(out).toContain('2. textbox "Hotel": not reached');
  expect(await value('h')).toBe('');
}, 20000);

it('reads every field again at the end, so one a later field emptied is told', async () => {
  const v = await show('<label>City <input id=a></label><label>Hotel <input id=b oninput="a.value=\'\'"></label>');
  const out = await fill([{ ref: ref(v, 'City'), text: 'Rome' }, { ref: ref(v, 'Hotel'), text: 'Astor' }]);
  expect(out).toMatch(/^Error: 1 of 2/);
  expect(out).toContain('1. textbox "City": changed by the page, now reads ""');
}, 20000);

it('keeps typed words readable, and hides only what a password field holds', async () => {
  const { noteDeclaredSecretsFromToolCalls, redactHandedCredentials } = await import('../../../credentials/secret-fields.js');
  const v = await show('<label>City <input></label><label>Password <input type=password oninput="this.value=\'x-\'+this.value"></label><h2>Trips to Portland, not hunter2-example</h2>');
  const fields = [{ ref: ref(v, 'City'), text: 'Portland' }, { ref: ref(v, '"Password"'), text: 'hunter2-example' }];
  noteDeclaredSecretsFromToolCalls(MAIN, [{ name: 'web_browse', arguments: { action: 'fill', fields } }]);
  const out = await fill(fields);
  expect(out).toContain('Trips to Portland');
  expect(out).toContain('(kept private)');
  expect(out).not.toContain('hunter2-example');
  expect(redactHandedCredentials(MAIN, 'Your trip to Portland is booked.')).toContain('Portland');
}, 20000);

it('fills a saved login by its name, only on its own site', async () => {
  const { executeTool } = await import('../index.js');
  const save = (name: string, site: string) => executeTool(MAIN, { id: 'c', name: 'credential_add', arguments: { service_name: name, description: 'a test login', credentials: { username: 'zq9-user-name', site } } });
  await save('shop', '127.0.0.1');
  await save('other', 'example.com');
  const v = await show('<label>City <input id=a></label><label>User <input id=b></label><h2>Trips to Portland</h2>');
  const login = (name: string) => fill([{ ref: ref(v, 'City'), text: 'Portland' }, { ref: ref(v, 'User'), text: `{{cred:${name}.username}}` }]);
  expect(await login('other')).toContain('Nothing was run');
  expect(await value('a')).toBe('');
  const out = await login('shop');
  expect(out).toContain('2 of 2');
  expect(out).toContain('Trips to Portland');
  expect(out).not.toContain('zq9-user-name');
  expect(await value('b')).toBe('zq9-user-name');
}, 20000);

it('fills twenty fields on a page with 1,500 rows', async () => {
  await show(Array.from({ length: 20 }, (_, i) => `<label>F${i}x <input></label>`).join('') + '<ul>' + '<li>a <a href=#>c</a></li>'.repeat(1500) + '</ul>');
  const ids = [...(await act({ action: 'state', query: 'textbox' })).matchAll(/\[(r\d+)\][^\n]*textbox/g)].map((m) => m[1]);
  expect(await fill(ids.map((id, i) => ({ ref: id, text: 'v' + i })))).toContain('20 of 20');
}, 60000);
