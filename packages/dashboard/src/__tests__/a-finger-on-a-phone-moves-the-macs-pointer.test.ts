// On a phone the live view is a trackpad: a finger moves the pointer from where it is, and taps, drags and scrolling happen there.
import { expect, it } from 'vitest';
import { arrow, onPhone, picture, pointer, presses, touch } from './helpers/phone';
import { open } from './helpers/stand-in-mac';

const inControl = async () => {
  const tab = await onPhone();
  expect(await arrow(tab)).toBeNull();
  await tab.getByText('Take control').tap();
  await expect.poll(async () => (await pointer(tab)).length).toBe(1);
  near((await pointer(tab))[0], 400, 300);
  await tab.waitForTimeout(100);   // the picture grows when the line about the login screen goes
  return { tab, box: await picture(tab) };
};
const near = (a: { x: number; y: number }, x: number, y: number) => { expect(Math.abs(a.x - x)).toBeLessThanOrEqual(3); expect(Math.abs(a.y - y)).toBeLessThanOrEqual(3); };

it('the pointer moves by as much as the finger, no button down, and a tap anywhere clicks where the pointer is', async () => {
  const { tab, box } = await inControl();
  const perPixel = 800 / box.width;
  await touch(tab, [[[box.x + 20, box.y + 20]], [[box.x + 60, box.y + 40]]]);
  const moved = (await pointer(tab)).at(-1)!;
  // The first 12 by 6 pixels only tell the movement from a tap.
  near(moved, 400 + 28 * perPixel, 300 + 14 * perPixel);
  // A nudge is a movement too, not a tap, and the pointer does not jump: it goes the little that is left of it.
  await touch(tab, [[[box.x + 100, box.y + 100]], [[box.x + 88, box.y + 100]]]);
  const nudged = (await pointer(tab)).at(-1)!;
  near(nudged, moved.x - 1.2 * perPixel, moved.y);
  expect(presses(await pointer(tab))).toEqual([]);
  near((await arrow(tab))!, nudged.x, nudged.y);

  const before = (await pointer(tab)).length;
  await touch(tab, [[[box.x + 5, box.y + 5]]]);
  await touch(tab, [[[box.x - 10, box.y + 5]]]);   // on the black beside the picture
  const clicks = (await pointer(tab)).slice(before);
  expect(presses(clicks)).toEqual([1, 0, 1, 0]);
  for (const c of clicks) near(c, nudged.x, nudged.y);
  await tab.close();
});

it('the pointer reaches the last pixel of the Mac\'s screen and stops there', async () => {
  const { tab, box } = await inControl();
  await touch(tab, [[[box.x + 10, box.y + 10]], [[box.x + box.width, box.y + box.height]], [[box.x + box.width, 800]]]);
  expect((await pointer(tab)).at(-1)).toEqual({ down: 0, x: 799, y: 599 });
  await tab.close();
});

it('two fingers tapping are a right click, a held finger drags, two fingers moving scroll, all where the pointer is', async () => {
  const { tab, box } = await inControl();
  const since = async (act: () => Promise<void>) => { const n = (await pointer(tab)).length; await act(); return (await pointer(tab)).slice(n); };
  const [x, y] = [box.x + 30, box.y + 30];
  const right = await since(() => touch(tab, [[[x, y], [x + 60, y]]]));
  expect(presses(right)).toEqual([4, 0]);
  near(right.at(-1)!, 400, 300);

  const scrolled = await since(() => touch(tab, [[[x, y], [x + 60, y]], [[x, y + 120], [x + 60, y + 120]]]));
  expect(new Set(scrolled.map(s => s.down))).toEqual(new Set([0, 8]));
  for (const s of scrolled) near(s, 400, 300);

  const dragged = await since(() => touch(tab, [[[x, y]], [[x + 50, y]]], 1100));
  expect(presses(dragged)).toEqual([1, 0]);
  near(dragged.find(d => d.down)!, 400, 300);
  near(dragged.at(-1)!, 400 + 45 * 800 / box.width, 300);
  await tab.close();
});

it('who only watches sends nothing and sees no pointer', async () => {
  const tab = await onPhone();
  const box = await picture(tab);
  await touch(tab, [[[box.x + 20, box.y + 20]]]);
  await touch(tab, [[[box.x + 20, box.y + 20]], [[box.x + 90, box.y + 60]]]);
  await touch(tab, [[[box.x + 20, box.y + 20], [box.x + 60, box.y + 20]], [[box.x + 20, box.y + 90], [box.x + 60, box.y + 90]]]);
  expect(await pointer(tab)).toEqual([]);
  expect(await arrow(tab)).toBeNull();
  await tab.close();
});

it('with a mouse nothing changes: a press lands under the mouse, and no pointer is drawn', async () => {
  const tab = await open();
  await tab.getByText('Take control').click();
  const box = await picture(tab);
  await tab.mouse.click(box.x + 60, box.y + 30);
  const told = await pointer(tab);
  expect(presses(told)).toEqual([1, 0]);
  near(told[0], 60 * 800 / box.width, 30 * 800 / box.width);
  expect(await arrow(tab)).toBeNull();
  await tab.close();
});
