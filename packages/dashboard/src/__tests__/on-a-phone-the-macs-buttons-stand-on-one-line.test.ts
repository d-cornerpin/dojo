// Held upright, a phone shows every button of the live view on one line, also with a hand-over open and control on.
import { expect, it } from 'vitest';
import { open, type Tab } from './helpers/stand-in-mac';

const HANDED = [{ id: 'm1', agentName: 'Desk', seen: true, mac: { live: true } }];
/** Exactly these buttons, each large enough for a finger, on the glass and under nothing, and all on one line. */
const line = async (tab: Tab, width: number, names: string[]) => {
  const keys = tab.locator('.mac-buttons button');
  await expect.poll(() => keys.count()).toBe(names.length);
  const tops = await keys.evaluateAll((all) => all.map((k) => k.getBoundingClientRect().top));
  expect(new Set(tops).size).toBe(1);
  for (const name of names) {
    const key = tab.locator('.mac-buttons').getByRole('button', { name }), box = (await key.boundingBox())!;
    expect(Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(44);
    expect(box.x, name).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, name).toBeLessThanOrEqual(width);
    await key.tap({ trial: true });
  }
};

it.each([360, 390])('%i wide: watching and in control, the buttons stand on one line under a finger', async (width) => {
  const tab = await open({ hasTouch: true, isMobile: true, viewport: { width, height: 780 } }, undefined, undefined, HANDED);
  await line(tab, width, ['Disconnect', 'Return to agent', 'Take control']);
  await tab.getByText('Take control').tap();
  await line(tab, width, ['Disconnect', 'Keyboard', 'Return to agent', 'Release control']);
  expect((await tab.locator('.mac-buttons').boundingBox())!.height).toBeLessThanOrEqual(56);
  await tab.close();
});
