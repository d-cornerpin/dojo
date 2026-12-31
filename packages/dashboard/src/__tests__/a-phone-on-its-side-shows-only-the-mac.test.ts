// On a phone turned on its side the live view fills the screen; its buttons slide away when he takes control and come back by one touch.
import { expect, it } from 'vitest';
import { onPhone } from './helpers/phone';
import { open, type Server, type Tab } from './helpers/stand-in-mac';

const frame = async (tab: Tab) => (await tab.locator('.bg-screen').first().boundingBox())!;
const FULL = { x: 0, y: 0, width: 844, height: 390 };

it('turned on its side it fills the screen; the buttons go with Take control, come back by the one in the corner, and all is as before upright', async () => {
  const tab = await onPhone();
  const upright = await frame(tab);
  await tab.setViewportSize({ width: 844, height: 390 });
  await expect.poll(() => frame(tab)).toEqual(FULL);
  await tab.getByText('Take control').tap();
  await tab.getByRole('button', { name: 'Release control' }).waitFor({ state: 'hidden' });
  await tab.getByRole('button', { name: 'Show the buttons' }).tap();
  await tab.getByRole('button', { name: 'Release control' }).waitFor();
  await tab.getByRole('button', { name: 'Hide the buttons' }).tap();
  await tab.getByRole('button', { name: 'Release control' }).waitFor({ state: 'hidden' });
  // Given back in Activity: the buttons are there again, so that he sees he only watches.
  await tab.evaluate(() => { window.dispatchEvent(new Event('dojo-mac-returned')); });
  await tab.getByText('Take control').waitFor();
  // So they are after a lost connection, too.
  await tab.getByText('Take control').tap();
  await tab.getByRole('button', { name: 'Release control' }).waitFor({ state: 'hidden' });
  await tab.evaluate(() => (window as never as { server: Server }).server.close());
  await tab.getByText('Reconnect').tap();
  await tab.getByRole('button', { name: 'Hide the buttons' }).waitFor();
  await tab.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => tab.getByRole('button', { name: /the buttons/ }).count()).toBe(0);
  expect((await frame(tab)).width).toBe(upright.width);
  await tab.close();
});

it('a low window with a mouse keeps its buttons above the picture', async () => {
  const tab = await open({ viewport: { width: 844, height: 390 } });
  await tab.getByText('Take control').click();
  await tab.getByText('Release control').waitFor();
  expect((await frame(tab)).width).toBe(600);
  expect(await tab.getByRole('button', { name: /the buttons/ }).count()).toBe(0);
  await tab.close();
});
