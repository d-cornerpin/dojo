// What an agent could do with mouse_click, mouse_move, keyboard_type and screen_screenshot, it can do with mac_control,
// by the new words and by the old ones that saved techniques still hold.
import { afterEach, expect, it, vi } from 'vitest';
import { macWindow } from './mac-window.js';
import { MAIN } from './scratch-dojo.js';

const look = vi.hoisted(() => vi.fn(async (_id: string, _args: object) => 'A form with a Save button'));
vi.mock('../../surface/picture.js', async (orig) => ({ ...await orig<object>(), screenRead: look }));
const { mac, mode, text, asks, acts } = await macWindow('mac-old-tools');
const { stoppedAgents } = await import('../../shared-state.js');
afterEach(() => { stoppedAgents.delete(MAIN); look.mockClear(); });
const sent = () => { const { id: _id, op: _op, begin: _begin, ...rest } = asks().at(-1)!; return rest; };

it.each<[string, string, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>, RegExp]>([
  ['a click', 'mouse_click', { x: 10, y: 20 }, { action: 'click', x: 10, y: 20 }, { x: 10, y: 20, clicks: 1, right: false }, /^Clicked left at \(10, 20\)/],
  ['a click left of the main display', 'mouse_click', { x: -456, y: -5 }, { action: 'click', x: -456, y: -5 }, { x: -456, y: -5, clicks: 1, right: false }, /at \(-456, -5\)/],
  ['a right click', 'mouse_click', { x: 1, y: 2, click_type: 'right' }, { action: 'click', x: 1, y: 2, button: 'right' }, { x: 1, y: 2, clicks: 1, right: true }, /^Clicked right/],
  ['a double click', 'mouse_click', { x: 1, y: 2, click_type: 'double' }, { action: 'click', x: 1, y: 2, button: 'double' }, { x: 1, y: 2, clicks: 2, right: false }, /^Clicked double/],
  ['the pointer without a click', 'mouse_move', { x: 7, y: 8 }, { action: 'hover', x: 7, y: 8 }, { x: 7, y: 8 }, /pointer is at \(7, 8\)/],
  ['a text into the app in front', 'keyboard_type', { text: 'a\nb' }, { action: 'type', text: 'a\nb' }, { text: 'a\nb' }, /^Typed 3 characters\. Not checked.*in a textbox/],
  ['a shortcut', 'keyboard_type', { key_combo: 'cmd+shift+3' }, { action: 'press', key: 'cmd+shift+3' }, { key: 'cmd+shift+3' }, /^Pressed cmd\+shift\+3\./],
  ['a text and then a key', 'keyboard_type', { text: 'abc', key_combo: 'return' }, { action: 'type', text: 'abc', key: 'return' }, { text: 'abc', key: 'return' }, /^Typed 3 characters\. Pressed return\./],
])('%s', async (_what, old, oldArgs, args, asked, says) => {
  expect(await mac(String(args.action), args)).toMatch(says);
  expect(sent()).toEqual(asked);
  const out = await text(MAIN, old, oldArgs);
  expect(out).toMatch(says);
  expect(out).toContain(`"${old}" is now "mac_control"`);
  expect(sent()).toEqual(asked);
});
it('a look at the whole screen, at a part of it, and with a question', async () => {
  const region = { x: -10, y: 0, width: 30, height: 40 };
  expect(await mac('display')).toBe('A form with a Save button');
  await mac('display', { region, query: 'Save' });
  await text(MAIN, 'screen_screenshot', { region, query: 'Save' });
  await text(MAIN, 'screen_read', {});
  expect(look.mock.calls.map(([, a]) => a)).toEqual([{ action: 'display' }, ...[1, 2].map(() => ({ action: 'display', region, query: 'Save' })), { action: 'display' }]);
  look.mockResolvedValueOnce('Error: Screen read failed: no permission');
  expect(await mac('display')).toBe('Error: Screen read failed: no permission');
});
it('an unknown click, an unknown key and an empty call are named, and nothing is sent', async () => {
  expect(await text(MAIN, 'mouse_click', { x: 1, y: 2, click_type: 'middle' })).toMatch(/^Error: .*'left' \| 'right' \| 'double'/);
  expect(await text(MAIN, 'keyboard_type', {})).toMatch(/^Error: press needs key/);
  expect(await text(MAIN, 'keyboard_type', { text: 'hello', key_combo: 'nonsense' })).toMatch(/^Error: Unknown key\. Nothing was sent/);
  expect(acts()).toEqual([]);
});
it('says when macOS does not allow it', async () => {
  mode('denied');
  expect(await mac('click', { x: 1, y: 2 })).toMatch(/^Error: macOS has not allowed/);
});
it('with the Stop already standing nothing is started', async () => {
  stoppedAgents.add(MAIN);
  expect(await mac('press', { key: 'return' })).toMatch(/^Error: Not started/);
  expect(asks()).toEqual([]);
});
it('a long text has longer than a short one to be typed', async () => {
  mode('long');
  expect(await mac('type', { text: 'z'.repeat(200) })).toContain('Typed 200 characters.');
}, 15_000);
it('a text of any length is typed', async () => {
  expect(await text(MAIN, 'keyboard_type', { text: 'z'.repeat(20_000) })).toContain('Typed 20000 characters.');
});
it('keys for a named app go to it in the one call, and when it does not come to the front the fact is said', async () => {
  expect(await mac('press', { key: 'cmd+s', app: 'Notes' })).toMatch(/^Pressed cmd\+s\./);
  expect(sent()).toEqual({ key: 'cmd+s', app: 'Notes' });
  expect(asks()).toHaveLength(1);
  mode('other-front');
  expect(await mac('press', { key: 'cmd+s', app: 'Notes' })).toMatch(/^Error: "Notes" is not in front: "Mail" is\. Nothing was sent\./);
  expect(await mac('type', { text: 'abc', app: 'Notes' })).toMatch(/^Error: "Notes" is not in front: "Mail" is\. This step stopped part way/);
});
