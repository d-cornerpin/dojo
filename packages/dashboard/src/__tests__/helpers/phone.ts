// The live view on a phone, in portrait or on its side, and fingers on its glass.
import { open, type Server, type Tab } from './stand-in-mac';

export const onPhone = (sideways = false) => open({ hasTouch: true, isMobile: true, viewport: sideways ? { width: 844, height: 390 } : { width: 390, height: 844 } });
export const picture = async (tab: Tab) => (await tab.locator('.bg-screen canvas').boundingBox())!;

/** Puts one finger or two down at the first places, moves them through the rest and lifts them. `hold`: how long they rest first. */
export async function touch(tab: Tab, path: number[][][], hold = 0) {
  const glass = await tab.context().newCDPSession(tab);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', at: number[][]) =>
    glass.send('Input.dispatchTouchEvent', { type, touchPoints: at.map(([x, y], id) => ({ x, y, id })) });
  await send('touchStart', path[0]);
  await tab.waitForTimeout(hold);
  // Small steps, as a finger makes them.
  for (let i = 1; i < path.length; i++) for (let n = 1; n <= 10; n++) {
    await send('touchMove', path[i].map(([x, y], f) => [path[i - 1][f][0] + (x - path[i - 1][f][0]) * n / 10, path[i - 1][f][1] + (y - path[i - 1][f][1]) * n / 10]));
  }
  await send('touchEnd', []);
  await tab.waitForTimeout(60);   // the library sends the last movement after a pause of its own
}

const said = (tab: Tab) => tab.evaluate(() => (window as never as { server: Server }).server.said);
/** Everything the Mac was told of the pointer: the buttons that are down, and its place on the 800 by 600 screen. */
export const pointer = async (tab: Tab) => (await said(tab)).filter(m => m[0] === 5).map(m => ({ down: m[1], x: m[2] * 256 + m[3], y: m[4] * 256 + m[5] }));
/** Every key the Mac was told of, in order: `+` pressed, `-` let go, and its number. */
export const keys = async (tab: Tab) => (await said(tab)).filter(m => m[0] === 4).map(m => (m[1] ? '+' : '-') + (m[6] * 256 + m[7]).toString(16));
/** The buttons in the order they went down and up. */
export const presses = (told: { down: number }[]) => told.map(t => t.down).filter((d, i, all) => d !== (all[i - 1] ?? 0));
/** Where the drawn arrow points, on the Mac's own screen. */
export const arrow = (tab: Tab) => tab.evaluate(() => {
  const c = document.querySelector('.bg-screen canvas')!.getBoundingClientRect(), a = document.querySelector<HTMLElement>('.mac-pointer');
  if (!a?.offsetWidth) return null;
  const box = a.getBoundingClientRect(), { marginLeft, marginTop } = getComputedStyle(a);
  return { x: (box.x - parseFloat(marginLeft) - c.x) * 800 / c.width, y: (box.y - parseFloat(marginTop) - c.y) * 600 / c.height };
});
