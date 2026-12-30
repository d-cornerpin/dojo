// A key or a mouse button held in the live view is let go on the Mac before the view only watches, and when the focus leaves the picture.
import { expect, it } from 'vitest';
import { open, type Server, type Tab } from './helpers/stand-in-mac';

const SHIFT = [255, 225];
/** What the Mac was told of the Shift key and of the mouse button: 1 down, 0 up, in the order it came. */
const heard = (tab: Tab) => tab.evaluate(([a, b]) => {
  const { said } = (window as never as { server: Server }).server;
  const pointer = said.filter(m => m[0] === 5).map(m => m[1]);
  return { shift: said.filter(m => m[0] === 4 && m[6] === a && m[7] === b).map(m => m[1]), button: pointer.filter((v, i) => v !== (pointer[i - 1] ?? 0)) };
}, SHIFT);
const onPicture = async (tab: Tab) => {
  await tab.getByText('Take control').click();
  const box = (await tab.locator('.bg-screen canvas').boundingBox())!;
  await tab.mouse.move(box.x + 60, box.y + 50);
};
// Pressed without the mouse, whose button is held.
const press = (tab: Tab, name: string) => tab.evaluate((n) => { [...document.querySelectorAll('button')].find(b => b.textContent === n)!.click(); }, name);

it.each(['Return to agent', 'Release control'])('%s lets go of a held key and a held button, and sends nothing after', async (name) => {
  const tab = await open({}, undefined, undefined, [{ id: 'm1', agentName: 'Desk', seen: true, mac: { live: true } }]);
  await onPicture(tab);
  await tab.keyboard.down('Shift');
  await tab.mouse.down();
  await expect.poll(() => heard(tab)).toEqual({ shift: [1], button: [1] });
  await press(tab, name);
  await tab.getByText('Take control').waitFor();
  expect(await heard(tab)).toEqual({ shift: [1, 0], button: [1, 0] });
  const count = () => tab.evaluate(() => (window as never as { server: Server }).server.said.filter(m => m[0] === 4 || m[0] === 5).length);
  const before = await count();
  await tab.mouse.move(200, 200);
  await tab.mouse.up();
  await tab.keyboard.up('Shift');
  await tab.waitForTimeout(100);
  expect(await count()).toBe(before);
  await tab.close();
}, 30_000);

it('a key still held when the focus goes to another field is let go, and control stays', async () => {
  const tab = await open();
  await onPicture(tab);
  await tab.keyboard.down('Shift');
  await expect.poll(() => heard(tab)).toEqual({ shift: [1], button: [] });
  await tab.getByLabel('Composer').focus();
  await expect.poll(() => heard(tab)).toEqual({ shift: [1, 0], button: [] });
  await tab.getByText('Release control').waitFor();
  await tab.close();
}, 30_000);
