// Two fingers of a hand on a phone: they land one after the other, go unequal ways and spread a little. A page on the Mac scrolls with them.
import { expect, it } from 'vitest';
import { keys, onPhone, picture, pointer, presses, touch } from './helpers/phone';

it.each([['a short flick', 45, 90], ['a slide', 130, 300]])('%s up the enlarged picture turns the wheel step after step, and is no pinch', async (_name, way, least) => {
  const tab = await onPhone();
  await tab.getByText('Take control').tap();
  await tab.waitForTimeout(150);
  await touch(tab, [[[165, 230], [225, 230]], [[105, 230], [285, 230]]]);
  const big = await picture(tab), before = (await pointer(tab)).length;

  const glass = await tab.context().newCDPSession(tab);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', at: number[][]) =>
    glass.send('Input.dispatchTouchEvent', { type, touchPoints: at.map(([x, y], id) => ({ x, y, id })) });
  await send('touchStart', [[150, 320]]);
  await tab.waitForTimeout(30);
  await send('touchStart', [[150, 320], [204, 301]]);
  for (let i = 1; i <= 12; i++) {
    const part = i / 12;
    await send('touchMove', [[150 + 4 * part, 320 - way * part], [204 + 10 * part, 301 - way * 0.85 * part ** 1.3]]);
    await tab.waitForTimeout(16);
  }
  await send('touchEnd', []);
  await tab.waitForTimeout(60);

  const down = presses((await pointer(tab)).slice(before)).filter(Boolean);
  expect(down.filter(d => d === 16).length).toBeGreaterThanOrEqual(least);
  expect(down).not.toContain(8);
  expect(await picture(tab)).toEqual(big);
  expect(await keys(tab)).toEqual([]);
  await tab.close();
});
