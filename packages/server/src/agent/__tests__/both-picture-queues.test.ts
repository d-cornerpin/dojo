// Both ways to a full-page picture share one turn, the main agent goes next, and a page's length does not set the size.
import { expect, it, vi } from 'vitest';
import { isPrimaryAgent } from '../../config/platform.js';

const shots = vi.hoisted(() => [] as Array<{ clip?: { height: number }; done: () => void }>);
const page = {
  evaluate: async () => ({ width: 1280, height: 100000 }),
  setContent: async () => {}, goto: async () => {}, waitForTimeout: async () => {},
  screenshot: (o: { clip?: { height: number } }) => new Promise(r => shots.push({ clip: o.clip, done: () => r(Buffer.from('x')) })),
};
vi.mock('../../services/vision-model.js', () => ({ getEffectiveVisionModel: () => null }));
const browser = { isConnected: () => true, on: () => {}, close: async () => {}, newContext: async () => ({ newPage: async () => page, close: async () => {} }) };
vi.mock('playwright', () => ({ chromium: { launch: async () => browser } }));
vi.mock('../net-guard.js', () => ({ assertPublicHttpTarget: async () => {}, NetGuardError: class extends Error {} }));
vi.mock('../../config/platform.js', async original => ({ ...await original<object>(), isPrimaryAgent: (id?: string) => id === 'main' }));
import { abortInFlight } from '../shared-state.js';
import { captureSiteScreenshot, onePicture } from '../site-snapshot.js';
import { setCurrentCanvas } from '../canvas-state.js';
import { viewCanvas } from '../canvas-view.js';

it('draws one at a time across both ways, the main agent next, never the whole of a long page', async () => {
  expect(isPrimaryAgent('main')).toBe(true);
  const order: string[] = [];
  const canvas = (id: string) => { setCurrentCanvas(id, { kind: 'canvas', html: '<p>x</p>' } as never); return viewCanvas(id).then(result => { expect(result).toContain('Only the top left'); order.push(id); }); };
  const all = [captureSiteScreenshot('https://example.com/', 'site').then(() => { order.push('site'); })];
  await vi.waitFor(() => expect(shots).toHaveLength(1));
  all.push(canvas('helper'), canvas('main'));
  for (let n = 1; n <= 3; n++) {
    await vi.waitFor(() => expect(shots).toHaveLength(n));
    await new Promise(r => setTimeout(r, 20));
    expect(shots).toHaveLength(n);
    shots[n - 1].done();
  }
  await Promise.all(all);
  expect(order).toEqual(['site', 'main', 'helper']);
  for (const s of shots) expect(s.clip?.height).toBeLessThanOrEqual(8000);
});

it('cancels before the next turn and between the handoff and drawing', async () => {
  let finish!: () => void;
  const first = onePicture(() => new Promise<void>(r => { finish = r; }));
  const start = vi.fn(async () => 'wrong');
  const waiting = onePicture(start, 'wait');
  const next = onePicture(start, 'next');
  abortInFlight('wait', 'user-stop');
  await expect(waiting).rejects.toThrow(/stop/i);
  finish();
  queueMicrotask(() => abortInFlight('next', 'user-stop'));
  await first;
  await expect(next).rejects.toThrow(/stop/i);
  expect(start).not.toHaveBeenCalled();
});
it('closes the context when stopped in the middle of a drawing', async () => {
  const close = vi.fn(async () => { shots.at(-1)?.done(); });
  const count = shots.length;
  const spy = vi.spyOn(browser, 'newContext').mockResolvedValueOnce({ newPage: async () => page, close });
  const picture = captureSiteScreenshot('https://example.com/', 'drawing');
  await vi.waitFor(() => expect(shots).toHaveLength(count + 1));
  abortInFlight('drawing', 'user-stop');
  await expect(picture).rejects.toThrow(/stop/i);
  expect(close).toHaveBeenCalled();
  spy.mockRestore();
}, 5000);
it('explains a timeout without a library log', async () => {
  vi.spyOn(page, 'evaluate').mockRejectedValueOnce(Error('Timed out'));
  await expect(captureSiteScreenshot('https://example.com/')).rejects.toThrow('The page took too long to draw');
});
