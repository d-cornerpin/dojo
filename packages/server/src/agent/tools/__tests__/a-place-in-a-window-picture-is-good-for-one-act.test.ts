// mac_control display with app: a picture of that one window, whose named places have IDs for one act. The window, its picture and
// the picture model are stand-ins; the picture is resized for real.
import fs from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
const { shot, answer, sees } = vi.hoisted(() => ({ shot: vi.fn(), answer: vi.fn(), sees: vi.fn() }));
vi.mock('../../screen-picture.js', () => ({ takeScreenPicture: shot, SCREEN_PERMISSION_WORDS: 'Ensure screen recording permission is granted.' }));
vi.mock('../../ask-picture.js', () => ({ askPicture: answer, PictureModelTimeout: class extends Error {} }));
vi.mock('../../../services/vision-model.js', async (orig) => ({ ...(await orig<object>()), getEffectiveVisionModel: sees }));
const { macWindow } = await import('./mac-window.js');
const { HELPER, MAIN } = await import('./scratch-dojo.js');
const { home, by, mac, mode, ref, find, acts, asks, turn } = await macWindow('mac-picture', { system_control: '*' });
const { dotPicture } = await import('../../surface/picture.js');
const { endTurnContext, openTurnContext } = await import('../../turn-context.js');
const { macLooks } = await import('../../mac/contract.js');

const file = home + '/window.png';
/** The window's picture has this many pixels, and the model names these places, as parts of the picture. */
let pixels: [number, number], places: [string, number, number][], n = 0;
beforeEach(() => {
  pixels = [1600, 1200];
  places = [['Save', 0.5, 0.5], ['Cancel', 0.25, 0.75]];
  sees.mockReset().mockReturnValue({ modelId: 'see' + ++n, providerId: 'p', apiModelId: 'x', source: 'fallback' });
  shot.mockReset().mockImplementation(async () => { fs.writeFileSync(file, dotPicture(pixels)); return file; });
  answer.mockReset().mockImplementation(async (_a: string, _m: unknown, src: { data: string }, question: string) => {
    const png = Buffer.from(src.data, 'base64'), w = png.readUInt32BE(16), h = png.readUInt32BE(20);
    const points = (question.includes('white dot') ? [['dot', 0.72, 0.63] as const] : places).map(([name, x, y]) => [name, x * w, y * h]);
    return { text: JSON.stringify({ description: 'A chart', points }), cutNote: '' };
  });
});
/** A picture of the window by a model whose way of counting is known. */
async function picture(see = mac): Promise<string> {
  await see('display', { app: 'Trips' });
  await vi.waitFor(() => expect(answer.mock.calls.some((c) => String(c[3]).includes('white dot'))).toBe(true));
  await new Promise((r) => setImmediate(r));
  return see('display', { app: 'Trips' });
}
const id = (view: string, name: string) => new RegExp(`\\[(r\\d+)\\] ${name}`).exec(view)?.[1] ?? 'none';
const sent = () => asks().filter((q) => q.op === 'input');

it.each([[[800, 600]], [[1600, 1200]], [[2400, 1800]]])('of the one window asked for, at %o pixels, on a display left of the main one', async (size) => {
  pixels = size as [number, number];
  const view = await picture();
  expect(shot).toHaveBeenLastCalledWith(expect.objectContaining({ windowId: 9, region: undefined }));
  expect(view).toContain('A chart');
  expect(await mac('click', { ref: id(view, 'Save') })).toMatch(/^Clicked left at \(-400, 300\)\. Not checked/);
  expect(sent()).toEqual([expect.objectContaining({ x: -400, y: 300, clicks: 1, app: 'Trips', window: 9, frame: [-800, 0, 800, 600] })]);
  expect(fs.existsSync(file)).toBe(false);
});
it('a second act on the same picture clicks nothing, and a new picture is offered', async () => {
  const view = await picture();
  await mac('scroll', { ref: id(view, 'Save') });
  for (const name of ['Save', 'Cancel']) for (const button of ['left', 'right'])
    expect(await mac('click', { ref: id(view, name), button })).toMatch(/^Error: STALE\..*display for a new picture/);
  expect(sent()).toHaveLength(1);
  expect(id(await mac('display', { app: 'Trips' }), 'Save')).not.toBe('none');
});
it('nor a place of an older picture, or one after an act on a listed control', async () => {
  const old = await picture(), now = await mac('display', { app: 'Trips' });
  expect(await mac('click', { ref: id(old, 'Save') })).toContain('STALE');
  await mac('check', { ref: await find('Rush order'), checked: true });
  expect(await mac('click', { ref: id(now, 'Save') })).toContain('STALE');
  expect(sent()).toEqual([]);
});
it('looking spoils neither: the list stays good after a picture, the picture after a list', async () => {
  const list = await mac('state'), view = await picture();
  expect(await mac('type', { ref: ref(list, 'City'), text: 'Rome' })).toContain('Set and read back.');
  const again = await mac('display', { app: 'Trips' });
  await mac('state');
  expect(await mac('click', { ref: id(again, 'Cancel'), button: 'double' })).toContain('Clicked double at (-600, 450)');
  expect(view).toContain('Places in this window');
});
it.each([['moved', /window moved, closed or changed its size/], ['covered', /another window or the Dock, lies over that place/], ['off_screen', /off the screen/]])('the helper says %s: nothing was clicked', async (how, says) => {
  const view = await picture();
  mode(how);
  const said = await mac('click', { ref: id(view, 'Save') });
  expect(said).toMatch(says);
  expect(said).toMatch(/^Error: .*Nothing was clicked\..*display/);
  expect(acts()).toEqual([]);
  expect(await mac('click', { x: 5, y: 5 })).toContain('Clicked left at (5, 5)');   // a point of the screen is never held back
});
it('a place outside the window is left out and said', async () => {
  places.push(['Dock', 0.5, 1.2]);
  const view = await picture();
  expect([id(view, 'Save'), id(view, 'Dock')]).toEqual([expect.stringMatching(/^r/), 'none']);
  expect(view).toContain('1 named places lay outside the picture');
});
it('a picture that holds only a part of the window gives a description and no places', async () => {
  await picture();
  pixels = [1000, 1200];
  const view = await mac('display', { app: 'Trips' });
  expect(view).toContain('A chart');
  expect(view).toMatch(/No checked screen points/);
});
it('a window that cannot be told from another one is said, with what else can be done', async () => {
  mode('twins');
  expect(await mac('display', { app: 'Trips' })).toMatch(/^Error: This window cannot be pictured on its own.*display without app/);
  expect(shot).not.toHaveBeenCalled();
});
it('a place takes click and scroll only, and stays good after that is said', async () => {
  const save = id(await picture(), 'Save');
  expect(await mac('type', { ref: save, text: 'x' })).toMatch(/takes only click and scroll\. Nothing was done/);
  expect(await mac('click', { ref: save })).toContain('Clicked left');
});
it('a person at the Mac stops the click once, and the same place serves the next call', async () => {
  turn();
  const save = id(await picture(), 'Save');
  mode('person');
  expect(await mac('click', { ref: save })).toContain('was not done');
  expect(await mac('click', { ref: save })).toContain('Clicked left');
});
it('while another agent works on the screen a picture of a window comes at once; the late look says nothing and holds nobody', async () => {
  for (const who of [MAIN, HELPER]) openTurnContext(who);
  await by(HELPER)('type', { ref: ref(await by(HELPER)('state'), 'City'), text: 'Rome' });
  await mac('press', { key: 'tab' });
  mode('took-back');
  const { tookBack } = await import('../../surface/late.js'), from = Date.now(), looks = asks().length;
  expect(await tookBack(HELPER)).toBe('');
  expect([Date.now() - from < 2500, asks().length]).toEqual([true, looks]);
  expect(await by(HELPER)('display', { app: 'Trips' })).toContain('A chart');
  expect(await by(HELPER)('display')).not.toMatch(/^Error/);
  endTurnContext(MAIN);
  expect(await tookBack(HELPER)).toContain('the app took back what you set');
});
it('after another agent used the screen the picture is no longer good, also for one that only looked', async () => {
  for (const who of [MAIN, HELPER]) openTurnContext(who);
  const save = id(await picture(by(HELPER)), 'Save');
  await mac('press', { key: 'tab' });
  endTurnContext(MAIN);
  const from = sent().length;
  expect(await by(HELPER)('click', { ref: save })).toContain('STALE');
  expect(sent()).toHaveLength(from);
});
it('nor in a later turn', async () => {
  turn();
  const save = id(await picture(), 'Save');
  endTurnContext(MAIN);
  turn();
  expect(await mac('click', { ref: save })).toContain('STALE');
  expect(sent()).toEqual([]);
});
it('two places with the same words are told apart by where they are', async () => {
  places = [['Delete', 0.5, 0.25], ['Delete', 0.5, 0.75], ['Save', 0.1, 0.1]];
  const view = await picture();
  expect(view).toMatch(/\] Delete \(at -400, 150\), \[r\d+\] Delete \(at -400, 450\), \[r\d+\] Save\s/);
});
it('a model that cannot see gets no picture: the agent reads where the file is and which setting to choose', async () => {
  sees.mockReturnValue(null);
  expect(await mac('display', { app: 'Trips' })).toMatch(/^Screenshot saved to: .*\nNo model that can see is set/);
  expect(answer).not.toHaveBeenCalled();
});
it('without the permission to record the screen one line names the step', async () => {
  shot.mockResolvedValue(null);
  expect(await mac('display', { app: 'Trips' })).toMatch(/^Error: .*Ensure screen recording permission is granted\.$/);
});
it('a list that cannot say it all names the picture, only when a model can see', async () => {
  mode('page');
  expect(await mac('state')).toContain('use display with app');
  sees.mockReturnValue(null);
  expect(await mac('state')).not.toContain('use display with app');
  mode('ok');
  sees.mockReturnValue({ modelId: 'x' });
  expect(await mac('state')).not.toContain('use display with app');
});
it('no picture: a window that closed is told apart from a permission that is missing', async () => {
  shot.mockResolvedValue(null);
  expect(await mac('display', { app: 'Trips' })).toMatch(/^Error: .*Ensure screen recording permission is granted/);
  shot.mockImplementation(async () => { mode('twins'); return null; });
  expect(await mac('display', { app: 'Trips' })).toMatch(/^Error: .*window closed or changed before the picture was taken/);
});
it('app and region together are asked about, and a picture is a look', async () => {
  expect(await mac('display', { app: 'Trips', region: { x: 0, y: 0, width: 5, height: 5 } })).toContain('takes app or region');
  expect(macLooks({ action: 'display', app: 'Trips' })).toBe(true);
});
