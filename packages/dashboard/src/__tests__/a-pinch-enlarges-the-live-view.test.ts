// On a phone a pinch enlarges the live view, and the Mac hears nothing of it. Two fingers scroll the Mac in control, and move the enlarged picture while watching.
import { expect, it } from 'vitest';
import { arrow, keys, onPhone, picture, pointer, presses, touch } from './helpers/phone';

const middle = { x: 195, y: 230 };
const pinch = (from: number, to: number) => [[[middle.x - from, middle.y], [middle.x + from, middle.y]], [[middle.x - to, middle.y], [middle.x + to, middle.y]]];

it.each([['in control', true], ['only watching', false]])('%s: a pinch enlarges around the fingers, and a pinch back fits it', async (_name, control) => {
  const tab = await onPhone();
  if (control) await tab.getByText('Take control').tap();
  await tab.waitForTimeout(150);
  const fit = await picture(tab);
  const told = (await pointer(tab)).length;
  await touch(tab, pinch(40, 120));
  const big = await picture(tab);
  expect(big.width / fit.width).toBeGreaterThan(2.7);
  expect(big.width / fit.width).toBeLessThan(3.1);
  // The place of the Mac's screen that was between the fingers is still there.
  expect(Math.abs((middle.x - big.x) / big.width - (middle.x - fit.x) / fit.width)).toBeLessThan(0.01);
  expect(Math.abs((middle.y - big.y) / big.height - (middle.y - fit.y) / fit.height)).toBeLessThan(0.01);

  if (!control) {
    await touch(tab, [[[150, 200], [210, 200]], [[190, 230], [250, 230]]]);
    const moved = await picture(tab);
    expect(Math.abs(moved.x - big.x - 40)).toBeLessThan(2);
    expect(Math.abs(moved.y - big.y - 30)).toBeLessThan(2);
  }

  await touch(tab, pinch(140, 30));
  expect(Math.abs((await picture(tab)).width - fit.width)).toBeLessThan(1);
  expect((await pointer(tab)).length).toBe(told);
  expect(await keys(tab)).toEqual([]);
  await tab.close();
});

it('enlarged, the picture follows the pointer, two fingers scroll the Mac there, and a tap after a pinch lands where the arrow is seen', async () => {
  const tab = await onPhone();
  await tab.getByText('Take control').tap();
  await tab.waitForTimeout(150);
  await touch(tab, pinch(30, 120));
  const before = await picture(tab);
  await touch(tab, [[[60, 200]], [[380, 200]]]);
  expect((await picture(tab)).x).toBeLessThan(before.x - 50);

  const still = await picture(tab), place = (await arrow(tab))!;
  await touch(tab, [[[150, 280], [210, 280]], [[150, 160], [210, 160]]]);
  const wheel = await pointer(tab);
  expect(new Set(presses(wheel))).toEqual(new Set([16, 0]));
  expect(Math.abs(wheel.at(-1)!.x - place.x)).toBeLessThan(2);
  expect(await picture(tab)).toEqual(still);

  // Enlarged further around the far side, the picture would leave the pointer behind.
  await touch(tab, [[[40, 200], [80, 200]], [[30, 200], [90, 200]]]);
  const seen = await tab.locator('.mac-pointer').boundingBox();
  const frame = (await tab.locator('.bg-screen').first().boundingBox())!;
  expect(seen!.x).toBeGreaterThanOrEqual(frame.x - 3);
  expect(seen!.x + seen!.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
  const at = (await arrow(tab))!;
  await touch(tab, [[[100, 200]]]);
  const told = (await pointer(tab)).slice(wheel.length);
  expect(presses(told)).toEqual([1, 0]);
  expect(Math.abs(told.at(-1)!.x - at.x)).toBeLessThan(2);
  expect(Math.abs(told.at(-1)!.y - at.y)).toBeLessThan(2);
  await tab.close();
});
