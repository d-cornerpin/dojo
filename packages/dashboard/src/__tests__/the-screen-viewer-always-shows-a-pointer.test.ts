// Over the picture a person always sees the system's own arrow, and only that, whatever pointer shape the Mac sends.
import { expect, it } from 'vitest';
import { open, type Server, type Tab } from './helpers/stand-in-mac';

// The pointer over the picture, and the size of every canvas on the page but the picture's own: the library draws its shapes on one.
const pointer = (tab: Tab) => () => tab.evaluate(() => [
  document.querySelector<HTMLCanvasElement>('.bg-screen canvas')!.style.cursor,
  ...[...document.querySelectorAll<HTMLCanvasElement>('canvas')].filter(c => !c.closest('.bg-screen')).map(c => c.width * c.height),
]);
const ARROW = ['default'];
const send = (tab: Tab, w: number, h: number, opaque: boolean) => tab.evaluate(([a, b, o]) => (window as never as { server: Server }).server.cursor(a, b, o), [w, h, opaque]);
const reconnect = async (tab: Tab) => {
  await tab.evaluate(() => (window as never as { server: Server }).server.close());
  await tab.getByText('Reconnect').click();
  await tab.getByText('Take control').click();
};
const seen = expect.poll;

// With a touch screen the library keeps a canvas of its own for the pointer: nothing may ever be drawn there.
it.each([['a mouse', {}, ARROW], ['a touch screen beside it', { hasTouch: true }, [...ARROW, 0]]])('with %s: one arrow while the Mac sends no shape, a blank one or its own, and after a reconnect', async (_name, options, arrow) => {
  const tab = await open(options);
  await seen(pointer(tab)).toEqual(arrow);
  await tab.getByText('Take control').click();
  for (const [w, h, opaque] of [[20, 20, true], [16, 16, false], [20, 20, true], [0, 0, false]] as const) {
    await send(tab, w, h, opaque);
    // A pointer message after the shape: the viewer has read the shape and is still connected.
    await tab.waitForTimeout(50);
    await tab.mouse.move(100 + w, 200);
    expect(await pointer(tab)()).toEqual(arrow);
    await tab.getByRole('button', { name: 'Release control' }).waitFor();
  }
  await reconnect(tab);
  await seen(pointer(tab)).toEqual(arrow);
  await tab.close();
}, 30_000);

it('a click on a zoomed and scrolled picture lands where the pointer\'s tip is', async () => {
  const tab = await open();
  await tab.getByText('Take control').click();
  const picture = () => tab.evaluate(() => {
    const dock = document.querySelector('.bg-screen')!; dock.scrollLeft = 1e4; dock.scrollTop = 1e4;
    const c = dock.querySelector('canvas')!.getBoundingClientRect(), v = dock.getBoundingClientRect();
    return { x: c.x, y: c.y, w: c.width, vx: v.x, vy: v.y };
  });
  const fit = (await picture()).w;
  await tab.getByRole('button', { name: 'Zoom in' }).click();
  await seen(async () => (await picture()).w).toBeGreaterThan(fit);
  const box = await picture();
  const at = { x: Math.round(Math.max(box.x, box.vx) + 90), y: Math.round(Math.max(box.y, box.vy) + 70) };
  await tab.mouse.click(at.x, at.y);
  const clicked = () => tab.evaluate(() => (window as never as { server: Server }).server.clicks[0]);
  await seen(clicked).toBeDefined();
  const [x, y] = await clicked();
  expect(Math.abs(x - (at.x - box.x) * 800 / box.w)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(y - (at.y - box.y) * 800 / box.w)).toBeLessThanOrEqual(1.5);
  await seen(pointer(tab)).toEqual(ARROW);
  await tab.close();
}, 30_000);
