import { expect, it, vi } from 'vitest';
import { fenceRanges } from '@dojo/shared';
import { MAIN, OPEN_SCOPE, scratchDojo } from './scratch-dojo.js';

const image = vi.hoisted(() => vi.fn());
const script = vi.hoisted(() => vi.fn());
vi.mock('../../screen-picture.js', () => ({ takeScreenPicture: image, SCREEN_PERMISSION_WORDS: 'missing permission' }));
vi.mock('../../stop-bound-run.js', () => ({ runBoundToTheStop: script }));
vi.mock('../../../services/vision-model.js', () => ({ getEffectiveVisionModel: () => ({modelId:'test'}) }));
vi.mock('../../ask-picture.js', () => ({ askPicture: async () => ({ text:'Error: from outside',cutNote:'' }) }));
vi.mock('../../../services/office-render.js', () => ({ isOfficeRenderable: (ext: string) => ext === '.docx', renderOfficeToHtml: async () => null }));
const { text, home } = await scratchDojo('external-mac', {'note.txt':'from outside','image.png':'image'}, { ...OPEN_SCOPE, system_control:['web_browse'] });
const { setCurrentCanvas } = await import('../../canvas-state.js');

it('distinguishes engine words from output through the executor', async () => {
  const check = async (name: string, count: number) => {
    const content = await text(MAIN,name,name==='applescript_run'?{script:'return 1'}:name==='mac_control'?{action:'display'}:{});
    if (count) expect(content).toContain('from outside');
    expect(fenceRanges(content),content).toHaveLength(count);
  };
  await check('canvas_read',0);
  setCurrentCanvas(MAIN,{kind:'canvas',path:home+'/note.txt'});
  await check('canvas_read',1);
  const marked = await text(MAIN,'canvas_read',{});
  const [fence] = fenceRanges(marked);
  expect(marked.slice(fence.bodyStart, fence.bodyEnd)).not.toContain('The canvas is showing');
  (await import('node:fs')).writeFileSync(home+'/blob.docx','x');
  setCurrentCanvas(MAIN,{kind:'canvas',path:home+'/blob.docx'});
  expect(await text(MAIN,'canvas_read',{})).toContain("can't be rendered");
  await check('canvas_read',0);
  const { dotPicture } = await import('../../surface/picture.js');
  (await import('node:fs')).writeFileSync(home+'/image.png',dotPicture([100,100]));
  image.mockResolvedValueOnce(null).mockResolvedValueOnce(home+'/image.png');
  await check('mac_control',0);
  await check('mac_control',1);
  script.mockResolvedValueOnce('').mockResolvedValueOnce('from outside');
  await check('applescript_run',0);
  await check('applescript_run',1);
});
