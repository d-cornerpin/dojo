// mac_control display through stand-ins: an invented picture, resized for real, and a scripted picture model.
import { afterAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

type Point = [string, number, number];
const { capture, ask, model, kept } = vi.hoisted(() => ({ capture: vi.fn(), ask: vi.fn(), model: { id: '' }, kept: new Map<string, string>() }));
vi.mock('../../screen-picture.js', () => ({ takeScreenPicture: capture, SCREEN_PERMISSION_WORDS: 'no permission' }));
vi.mock('../../ask-picture.js', () => ({ askPicture: ask, PictureModelTimeout: class extends Error {} }));
vi.mock('../../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ get: () => undefined }) }) }));
vi.mock('../../../services/vision-model.js', () => ({ getEffectiveVisionModel: () => (model.id ? { modelId: model.id, apiModelId: 'x', providerId: 'p', source: 'fallback' } : null) }));
vi.mock('../../../config/config-value.js', () => ({ getConfigValue: (k: string) => kept.get(k) ?? null, setConfigValue: (k: string, v: string) => { kept.set(k, v); } }));
vi.mock('../../stop-bound-run.js', () => ({
  runBoundToTheStop: async (program: string, args: string[]) => {
    if (program !== 'sips') throw new Error('only the invented picture may be resized');
    return execFileSync('/usr/bin/sips', args, { encoding: 'utf8' });
  },
}));
const { dotPicture, screenRead } = await import('../picture.js');
const { imagePixelDimensions } = await import('../../../memory/budget.js');

const dir = mkdtempSync(path.join(tmpdir(), 'picture-'));
const file = path.join(dir, 'screen.png');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
let sizes: number[][] = [];
beforeEach(() => {
  model.id = `m${++n}`;
  sizes = [];
  capture.mockReset().mockImplementation(async () => { writeFileSync(file, dotPicture([1920, 1080])); return file; });
});

/** A model that answers with `points` (given as parts of the picture), counting in the way `count` says; `dot` replaces its answer to the dot. */
function answers(points: Point[], count: (w: number, h: number) => [number, number] = (w, h) => [w, h], dot?: () => string): void {
  const reply = (at: Point[], [w, h]: [number, number]): string => JSON.stringify({ description: 'A form with Save and Cancel', points: at.map(([name, x, y]) => [name, x * w, y * h]) });
  ask.mockReset().mockImplementation(async (_a: string, _m: unknown, src: { data: string }, question: string) => {
    const { width, height } = imagePixelDimensions(Buffer.from(src.data, 'base64'))!;
    sizes.push([width, height]);
    if (!question.includes('white dot')) return { text: reply(points, count(width, height)), cutNote: '' };
    return { text: dot ? dot() : reply([['dot', 0.72, 0.63]], count(width, height)), cutNote: '' };
  });
}
/** The first look, whose answer names no place yet, until its dot has been answered. */
async function firstLook(): Promise<string> {
  const said = await screenRead('a', {});
  await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
  await new Promise((r) => setImmediate(r));
  return said;
}
const FORM: Point[] = [['Save', 0.5, 0.5], ['Cancel', 0.25, 0.25]];
const shrinksTo = (edge: number) => (w: number, h: number): [number, number] => { const s = Math.min(1, edge / w); return [w * s, h * s]; };

it.each([
  ['pixels', undefined],
  ['thousandths', (): [number, number] => [1000, 1000]],
])('every named control gets its place on the screen from a model that counts %s, and the dot is asked about once', async (_how, count) => {
  answers(FORM, count);
  await firstLook();
  for (let i = 0; i < 2; i++) {
    const said = await screenRead('a', {});
    const at = [...said.matchAll(/(\w+) \[(\d+),(\d+)\]/g)].map((m) => [m[1], Number(m[2]), Number(m[3])]);
    expect(at.map((p) => p[0])).toEqual(['Save', 'Cancel']);
    for (const [got, want] of [[at[0], [960, 540]], [at[1], [480, 270]]]) {
      expect(Math.abs(Number(got[1]) - Number(want[0]))).toBeLessThanOrEqual(3);
      expect(Math.abs(Number(got[2]) - Number(want[1]))).toBeLessThanOrEqual(3);
    }
  }
  expect(ask).toHaveBeenCalledTimes(4);
  expect(existsSync(file)).toBe(false);
});

it('a model that shrinks the picture itself gives no place at the first look, and the right one from the second on', async () => {
  capture.mockImplementation(async () => { writeFileSync(file, dotPicture([1728, 1117])); return file; });
  answers(FORM, shrinksTo(768));
  const first = await firstLook();
  expect(first).toContain('A form with Save and Cancel');
  expect(first).not.toContain('Screen points:');
  expect(await screenRead('a', {})).toMatch(/Save \[86[3-5],55[789]\]/);
  expect(ask).toHaveBeenCalledTimes(3);
});

it('the picture keeps as much as a standard model takes whole', async () => {
  answers(FORM);
  await firstLook();
  expect(sizes).toEqual([[1451, 816], [1456, 816]]);
});

it('a place in a region is counted from the corner of the screen', async () => {
  answers(FORM);
  await firstLook();
  capture.mockImplementation(async () => { writeFileSync(file, dotPicture([1000, 600])); return file; });
  expect(await screenRead('a', { region: { x: -1500, y: 50, width: 1000, height: 600 } })).toContain('Save [-1000,350], Cancel [-1250,200]');
  // Part of this one lies past the edge of the display.
  expect(await screenRead('a', { region: { x: 1400, y: 50, width: 1500, height: 600 } })).toContain('No checked screen points');
});

it('a model that points six pixels beside the dot is understood', async () => {
  answers(FORM, undefined, () => '{"points":[["dot",1054,514]]}');
  await firstLook();
  expect(await screenRead('a', {})).toContain('Save [960,540]');
});

it('a missed dot costs the points, never the description, and is asked about again a day later', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  onTestFinished(() => { vi.useRealTimers(); });
  answers(FORM, undefined, () => '{"points":[["dot",300,700]]}');
  await firstLook();
  for (let i = 0; i < 2; i++) {
    const said = await screenRead('a', {});
    expect(said).toContain('take the picture again later');
    expect(said).toContain('A form with Save and Cancel');
    expect(said).toContain('No checked screen points');
    expect(said).not.toContain('Screen points:');
  }
  expect(ask).toHaveBeenCalledTimes(4);
  expect([...kept.keys()].some((k) => k.includes(`"${model.id}"`))).toBe(false);
  vi.advanceTimersByTime(86_400_000);
  answers(FORM);
  await firstLook();
  expect(await screenRead('a', {})).toContain('Save [960,540]');
});

it('an answer with words around its JSON is read, and one in plain words is passed on', async () => {
  answers(FORM);
  await firstLook();
  ask.mockResolvedValueOnce({ text: 'Here it is:\n```json\n{"description":"A Save button","points":[["Save",725.5,408]]}\n```\nDone.', cutNote: '' });
  expect(await screenRead('a', {})).toMatch(/A Save button[\s\S]*Save \[960,540\]/);
  ask.mockResolvedValueOnce({ text: 'A Save button on the left', cutNote: '' });
  expect(await screenRead('a', {})).toMatch(/A Save button on the left[\s\S]*No checked screen points/);
});

it('without a model that can see the agent gets the picture as a file, and the answer names the setting', async () => {
  model.id = '';
  expect(await screenRead('a', {})).toMatch(/^Screenshot saved to: .*\n.*allback vision model/);
  expect(existsSync(file)).toBe(true);
});
