import { afterAll, expect, it, vi } from 'vitest';
vi.mock('../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
const seen = vi.hoisted(() => [] as string[]);
vi.mock('../../ask-picture.js', () => ({ askPicture: async (_a: string, _m: unknown, p: { data: string }) => { const b = Buffer.from(p.data, 'base64'); seen.push(b.readUInt32BE(16) + 'x' + b.readUInt32BE(20)); return { text: 'seen', cutNote: '' }; } }));
vi.mock('../../../services/vision-model.js', async (o) => ({ ...(await o<object>()), getEffectiveVisionModel: () => 'm' }));
const { getBrowser } = await import('../../site-snapshot.js');
const { scratchDojo } = await import('./scratch-dojo.js');
await scratchDojo('wide-table', {});
const { viewCanvas } = await import('../../canvas-view.js');
const { setCurrentCanvas } = await import('../../canvas-state.js');
afterAll(async () => { if (!chromiumReady()) return; await (await getBrowser()).close(); });
import { chromiumReady } from '../../../services/chromium.js';
it.runIf(chromiumReady())('wide, short, and long pages', async () => {
  const out: Record<string, string> = {};
  for (const [n, html] of Object.entries({ short: '<p>x</p>', wide: '<table><tr>' + '<td style="min-width:120px">cell</td>'.repeat(30) + '</tr></table>', long: '<div style="height:20000px">x</div>' })) {
    setCurrentCanvas('a', { kind: 'canvas', html } as never); const r = await viewCanvas('a'); out[n] = seen.at(-1) + ' | ' + r;
  }
  expect(parseInt(out.wide)).toBeGreaterThan(3600);
  expect(out.wide).not.toContain('Only the top left');
  expect(out.short).toMatch(/^1280x900/);
  expect(out.long).toContain('1280x7900');
  expect(out.long).toMatch(/Only the top left 1280 by 7900 of the page's 1280 by 200\d\d pixels are shown\. For the rest, /);
}, 60_000);
