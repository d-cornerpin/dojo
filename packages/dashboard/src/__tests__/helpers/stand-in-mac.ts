// The real viewer and the real noVNC in a real browser, against a scripted VNC server in the page. The Mac's screen is 800x600.
import { afterAll, beforeAll } from 'vitest';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium, type Browser } from 'playwright';
import postcss from 'postcss';
import tailwind from 'tailwindcss';
import theme from '../../../tailwind.config.js';

/** What the relay says before the Mac's screen comes: it asks for the screen-sharing password, or it has signed in itself. */
const ASKS = [[1, 2], new Array(16).fill(7), [0, 0, 0, 0]];
export const SIGNED_IN = [[1, 1, 0, 0, 0, 0], []];

const SERVER = (before: number[][]) => `
  window.fetch = async () => new Response(JSON.stringify({ ok: true, data: { password: 'x', items: window.yours ?? [] } }), { headers: { 'content-type': 'application/json' } });
  window.WebSocket = class {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    readyState = 0; said = []; binaryType = 'arraybuffer'; protocol = ''; onopen = null; onmessage = null; onclose = null; onerror = null; step = 0; clicks = [];
    constructor() { window.server = this; setTimeout(() => { this.readyState = 1; this.onopen?.({}); this.say([...'RFB 003.008\\n'].map(c => c.charCodeAt(0))); }); }
    say(bytes) { setTimeout(() => this.onmessage?.({ data: new Uint8Array(bytes).buffer })); }
    send(d) {
      const b = new Uint8Array(d.buffer ?? d, d.byteOffset ?? 0, d.byteLength);
      if (this.step >= 5 && b[0] === 5 && b[1] === 1) this.clicks.push([b[2] * 256 + b[3], b[4] * 256 + b[5]]);
      if (this.step >= 4) this.said.push([...b]);
      const next = [...${JSON.stringify(before)}, [3, 32, 2, 88, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0, 0, 0, 0, 1, 65]][this.step++]; if (next) this.say(next); }
    cursor(w, h, opaque) { this.say([0, 0, 0, 1, 0, 0, 0, 0, 0, w, 0, h, 255, 255, 255, 17, ...new Array(w * h * 4).fill(0), ...new Array(Math.ceil(w / 8) * h).fill(opaque ? 255 : 0)]); }
    close() { this.readyState = 3; setTimeout(() => this.onclose?.({ code: 1000, wasClean: true })); }
  };`;

let browser: Browser;
let page: string;
let style: string;
beforeAll(async () => {
  const src = path.join(import.meta.dirname, '../..');
  const content = [`${src}/components/ScreenShareViewer.tsx`, `${src}/components/ui/*.tsx`];
  style = (await postcss([tailwind({ ...theme, content })]).process(await readFile(`${src}/index.css`, 'utf8'), { from: undefined })).css;
  const { outputFiles } = await build({
    stdin: { resolveDir: src, loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { ScreenShareViewer } from './components/ScreenShareViewer';
      import { ToastProvider } from './hooks/useToast';
      createRoot(document.getElementById('root')).render(<ToastProvider><div style={{ width: 600, maxWidth: '100%', height: 400 }}><ScreenShareViewer /><input aria-label="Composer" /></div></ToastProvider>);` },
    bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
  });
  page = outputFiles[0].text;
  browser = await chromium.launch();
}, 60_000);
afterAll(() => browser?.close());

/** The live view of the scripted Mac; `yours` is what waits on the owner. */
export async function open(options: Parameters<Browser['newPage']>[0] = {}, before = ASKS, shows = 'Take control', yours: object[] = []) {
  const tab = await browser.newPage(options);
  await tab.route('**/*', r => r.fulfill({ contentType: 'text/html', body: `<meta name="viewport" content="width=device-width, initial-scale=1"><style>${style}</style><div id="root"></div>` }));
  await tab.goto('http://localhost/');
  await tab.evaluate(`window.yours = ${JSON.stringify(yours)};${SERVER(before)}`);
  await tab.addScriptTag({ content: page });
  await tab.getByText(shows).waitFor();
  return tab;
}
export type Tab = Awaited<ReturnType<typeof open>>;
export type Server = { clicks: number[][]; said: number[][]; cursor(...x: unknown[]): void; close(): void };
