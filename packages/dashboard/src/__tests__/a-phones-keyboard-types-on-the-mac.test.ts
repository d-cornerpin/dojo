// On a phone one button brings up its keyboard; what is typed goes to the Mac, with the keys a phone lacks beside it.
import { expect, it } from 'vitest';
import { keys, onPhone, picture, pointer, presses, touch } from './helpers/phone';
import { open, type Server, type Tab } from './helpers/stand-in-mac';

const KEY = { shift: 'ffe1', command: 'ffe9', enter: 'ff0d', erase: 'ff08', escape: 'ff1b', tab: 'ff09', left: 'ff51' };
const both = (key: string) => [`+${key}`, `-${key}`];
const letter = (c: string) => both(c.charCodeAt(0).toString(16));
const typing = (tab: Tab) => tab.evaluate(() => (document.activeElement as HTMLInputElement).ariaLabel ?? document.activeElement!.getAttribute('aria-label'));
const ready = async () => {
  const tab = await onPhone();
  expect(await tab.getByRole('button', { name: 'Keyboard' }).count()).toBe(0);
  await tab.getByText('Take control').tap();
  await tab.getByRole('button', { name: 'Keyboard' }).tap();
  await tab.waitForTimeout(150);   // the picture makes room for the keys
  return tab;
};

it('letters, capitals, signs, erasing and Return reach the Mac in order, and nothing typed is left on the page', async () => {
  const tab = await ready();
  expect(await typing(tab)).toBe('Type on the Mac');
  await tab.keyboard.type('a B?');
  await tab.keyboard.press('Backspace');
  await tab.keyboard.press('Backspace');
  await tab.keyboard.press('Enter');
  expect(await keys(tab)).toEqual([
    ...letter('a'), ...letter(' '), `+${KEY.shift}`, ...letter('B'), `-${KEY.shift}`, `+${KEY.shift}`, ...letter('?'), `-${KEY.shift}`,
    ...both(KEY.erase), ...both(KEY.erase), ...both(KEY.enter),
  ]);
  expect(await tab.getByLabel('Type on the Mac').inputValue()).toBe(' ');
  await tab.close();
});

it('a tap on the picture or on a key keeps the keyboard up; Command is held for the next key only', async () => {
  const tab = await ready();
  const box = await picture(tab);
  await touch(tab, [[[box.x + 50, box.y + 50]]]);
  expect(presses(await pointer(tab))).toEqual([1, 0]);
  for (const name of ['Esc', 'Tab', 'Left', 'Command']) await tab.getByRole('button', { name, exact: true }).tap();
  expect(await typing(tab)).toBe('Type on the Mac');
  await tab.keyboard.type('ca');
  expect(await keys(tab)).toEqual([...both(KEY.escape), ...both(KEY.tab), ...both(KEY.left), `+${KEY.command}`, ...letter('c'), `-${KEY.command}`, ...letter('a')]);
  await tab.close();
});

it.each([
  ['the keyboard is put away', (tab: Tab) => tab.getByRole('button', { name: 'Keyboard' }).tap()],
  ['control is given back', (tab: Tab) => tab.evaluate(() => { window.dispatchEvent(new Event('dojo-mac-returned')); })],
])('a held Command is let go when %s, and the keys go', async (_name, end) => {
  const tab = await ready();
  await tab.getByRole('button', { name: 'Command' }).tap();
  await end(tab);
  await expect.poll(() => keys(tab)).toEqual([`+${KEY.command}`, `-${KEY.command}`]);
  await expect.poll(() => tab.getByRole('button', { name: 'Esc' }).count()).toBe(0);
  await tab.keyboard.type('x');
  expect((await keys(tab)).length).toBe(2);
  await tab.close();
});

it('a pointer under the phone\'s keyboard is brought above it, and the picture keeps its size', async () => {
  const tab = await ready();
  const box = await picture(tab);
  const end = box.y + box.height / 2;
  await touch(tab, [[[box.x + 50, box.y + 20]], [[box.x + 50, box.y + 20 + box.height / 4]]]);
  // A stand-in for the keyboard, which headless Chromium lacks: the visible part of the page is made to end in the middle of the picture.
  await tab.evaluate(height => {
    const seen = window.visualViewport!;
    Object.defineProperty(seen, 'height', { configurable: true, value: height });
    seen.dispatchEvent(new Event('resize'));
  }, end);
  const tip = (await tab.locator('.mac-pointer').boundingBox())!;
  expect(tip.y + tip.height).toBeLessThanOrEqual(end + 1);
  expect((await picture(tab)).height).toBe(box.height);
  await tab.getByRole('button', { name: 'Keyboard' }).tap();
  await expect.poll(async () => (await tab.locator('.bg-screen').first().evaluate(o => o.scrollHeight - o.clientHeight))).toBe(0);
  await tab.close();
});

it('a connection lost while he types gives him the button to reconnect', async () => {
  const tab = await ready();
  await tab.evaluate(() => (window as never as { server: Server }).server.close());
  await tab.getByRole('button', { name: 'Reconnect' }).tap();
  await tab.getByText('Take control').waitFor();
  await tab.close();
});

it('with a mouse there is no Keyboard button, and typing over the picture works as before', async () => {
  const tab = await open();
  await tab.getByText('Take control').click();
  expect(await tab.getByRole('button', { name: 'Keyboard' }).count()).toBe(0);
  await tab.keyboard.type('a');
  expect(await keys(tab)).toEqual(letter('a'));
  await tab.close();
});
