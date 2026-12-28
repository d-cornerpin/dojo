// The real viewer and the real noVNC in a real browser, against a scripted VNC server that sends no cursor or a blank one. The Mac's screen is 800x600.
import { afterAll, beforeAll, expect, it } from 'vitest';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium, type Browser } from 'playwright';

const SERVER = `
  window.fetch = async () => new Response(JSON.stringify({ ok: true, data: { password: 'x' } }), { headers: { 'content-type': 'application/json' } });
  window.WebSocket = class {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    readyState = 0; binaryType = 'arraybuffer'; protocol = ''; onopen = null; onmessage = null; onclose = null; onerror = null; step = 0; clicks = [];
    constructor() { window.server = this; setTimeout(() => { this.readyState = 1; this.onopen?.({}); this.say([...'RFB 003.008\\n'].map(c => c.charCodeAt(0))); }); }
    say(bytes) { setTimeout(() => this.onmessage?.({ data: new Uint8Array(bytes).buffer })); }
    send(d) {
      const b = new Uint8Array(d.buffer ?? d, d.byteOffset ?? 0, d.byteLength);
      if (this.step >= 5 && b[0] === 5 && b[1] === 1) this.clicks.push([b[2] * 256 + b[3], b[4] * 256 + b[5]]);
      const next = [[1, 2], new Array(16).fill(7), [0, 0, 0, 0], [3, 32, 2, 88, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0, 0, 0, 0, 1, 65]][this.step++]; if (next) this.say(next); }
    cursor(w, h, opaque) { this.say([0, 0, 0, 1, 0, 0, 0, 0, 0, w, 0, h, 255, 255, 255, 17, ...new Array(w * h * 4).fill(0), ...new Array(Math.ceil(w / 8) * h).fill(opaque ? 255 : 0)]); }
    close() { this.readyState = 3; setTimeout(() => this.onclose?.({ code: 1000, wasClean: true })); }
  };`;

let browser: Browser;
let page: string;
beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: { resolveDir: path.join(import.meta.dirname, '..'), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { ScreenShareViewer } from './components/ScreenShareViewer';
      createRoot(document.getElementById('root')).render(<div style={{ width: 600, height: 400 }}><ScreenShareViewer /></div>);` },
    bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
  });
  page = outputFiles[0].text;
  browser = await chromium.launch();
}, 60_000);
afterAll(() => browser?.close());

async function open() {
  const tab = await browser.newPage();
  // The layout classes the zoomed picture needs in order to scroll; the app's stylesheet is not loaded.
  await tab.route('**/*', r => r.fulfill({ contentType: 'text/html', body: '<style>.h-full{height:100%}.w-full{width:100%}.flex{display:flex}.flex-col{flex-direction:column}.flex-1{flex:1}.min-h-0{min-height:0}.overflow-auto{overflow:auto}</style><div id="root"></div>' }));
  await tab.goto('http://localhost/');
  await tab.evaluate(SERVER);
  await tab.addScriptTag({ content: page });
  await tab.getByText('Take control').waitFor();
  return tab;
}
type Tab = Awaited<ReturnType<typeof open>>;
// The size of the picture the pointer is drawn with, 0 when nothing of it can be seen.
const pointer = (tab: Tab) => () => tab.evaluate(async () => {
  const url = /url\("?(data:[^")]+)/.exec(document.querySelector<HTMLCanvasElement>('.bg-screen canvas')!.style.cursor)?.[1];
  if (!url) return 0;
  const image = new Image(); image.src = url; await image.decode();
  const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
  const x = c.getContext('2d')!; x.drawImage(image, 0, 0);
  return x.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 0) ? Math.min(c.width, c.height) : 0;
});
type Server = { clicks: number[][]; cursor(...x: unknown[]): void; close(): void };
const send = (tab: Tab, w: number, h: number, opaque: boolean) => tab.evaluate(([a, b, o]) => (window as never as { server: Server }).server.cursor(a, b, o), [w, h, opaque]);
const reconnect = async (tab: Tab) => {
  await tab.evaluate(() => (window as never as { server: Server }).server.close());
  await tab.getByText('Reconnect').click();
  await tab.getByText('Take control').click();
};
const seen = expect.poll;

it('a person sees a pointer when the Mac sends no cursor or a blank one, and the Mac\'s own shape when it sends one', async () => {
  const tab = await open();
  await tab.getByText('Take control').click();
  await seen(pointer(tab)).toBe(12);
  await send(tab, 20, 20, true);
  await seen(pointer(tab)).toBe(20);
  await send(tab, 16, 16, false);
  await seen(pointer(tab)).toBe(12);
  await send(tab, 20, 20, true);
  await seen(pointer(tab)).toBe(20);
  await send(tab, 0, 0, false);
  await seen(pointer(tab)).toBe(12);
  await reconnect(tab);
  await seen(pointer(tab)).toBe(12);
  await tab.close();
}, 30_000);

it('the arrow is never doubled beside a shape the Mac sends', async () => {
  const tab = await open();
  await seen(pointer(tab)).toBe(12);
  await send(tab, 20, 20, true);
  await seen(pointer(tab)).toBe(20);
  expect(await tab.evaluate(() => [document.querySelector<HTMLCanvasElement>('.bg-screen canvas')!.style.cursor.match(/url\(/g)!.length, document.querySelectorAll('canvas').length])).toEqual([1, 1]);
  await tab.close();
}, 30_000);

it('a click on a zoomed and scrolled picture lands where the arrow\'s tip is', async () => {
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
  // The hot spot is the arrow's tip, its first pixel, at every zoom.
  expect(await tab.evaluate(() => document.querySelector<HTMLCanvasElement>('.bg-screen canvas')!.style.cursor)).toMatch(/^url\("?data:[^)]+\)(?: 0 0)?, default$/);
  await seen(pointer(tab)).toBe(12);
  await tab.close();
}, 30_000);

it('after a reconnect the Mac\'s old shape is not carried over', async () => {
  const tab = await open();
  await send(tab, 20, 20, true);
  await seen(pointer(tab)).toBe(20);
  await reconnect(tab);
  await seen(pointer(tab)).toBe(12);
  await tab.close();
}, 30_000);
