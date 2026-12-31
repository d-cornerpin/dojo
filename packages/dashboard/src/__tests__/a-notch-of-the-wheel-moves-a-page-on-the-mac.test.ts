// One notch of a mouse wheel over the live view is several clicks of the Mac's wheel, and a fast spin does not flood the line.
import { expect, it } from 'vitest';
import { picture, pointer, presses } from './helpers/phone';
import { open } from './helpers/stand-in-mac';

it('a notch is thirty clicks at its place, up and down; a spin sends no more than ten notches in a tenth of a second', async () => {
  const tab = await open();
  await tab.getByText('Take control').click();
  const box = await picture(tab);
  const turned = async (act: () => Promise<unknown>) => { const n = (await pointer(tab)).length; await act(); await tab.waitForTimeout(150); return (await pointer(tab)).slice(n); };
  await tab.mouse.move(box.x + 80, box.y + 60);
  await tab.waitForTimeout(150);
  const down = await turned(() => tab.mouse.wheel(0, 100));
  expect(presses(down)).toEqual(Array.from({ length: 30 }, () => [16, 0]).flat());
  for (const at of down) expect(Math.abs(at.x - 80 * 800 / box.width)).toBeLessThan(3);
  expect(presses(await turned(() => tab.mouse.wheel(0, -100)))).toEqual(Array.from({ length: 30 }, () => [8, 0]).flat());

  const spin = await turned(() => tab.locator('.bg-screen canvas').evaluate(c => {
    for (let i = 0; i < 200; i++) c.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }));
  }));
  const clicks = presses(spin).filter(Boolean).length;
  expect(clicks).toBeGreaterThanOrEqual(300);
  expect(clicks).toBeLessThanOrEqual(600);
  await tab.close();
});
