// screen_screenshot gives positions the mouse tools can use: one pixel per screen point, counted from the screen's corner.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';

const mac = vi.hoisted(() => ({ dpi: 72, ran: [] as string[][] }));
vi.mock('../stop-bound-run.js', () => ({
  programOnPath: () => true,
  runBoundToTheStop: async (program: string, argv: string[]) => {
    mac.ran.push([program, ...argv]);
    if (program === 'screencapture') (await import('node:fs')).writeFileSync(argv[argv.length - 1], 'png');
    return argv[0] === '-g' ? `/x.png\n  dpiWidth: ${mac.dpi}.000\n  pixelWidth: 2880\n` : '';
  },
}));
const callModel = vi.fn(async (_: unknown) => ({ content: 'a button', stopReason: 'end_turn' }));
vi.mock('../model.js', () => ({ callModel: (p: unknown) => callModel(p) }));
vi.mock('../../services/vision-model.js', () => ({
  getEffectiveVisionModel: () => ({ modelId: 'v', apiModelId: 'v', providerId: 'p', source: 'agent' }),
}));
vi.mock('../abortable-call.js', () => ({
  openAgentCall: () => ({ refused: false, signal: undefined, release: () => undefined, cutBy: () => null, cutByStop: () => false }),
}));

import { screenRead } from '../system-control.js';
import { takeScreenPicture } from '../screen-picture.js';

const resamples = (): string[][] => mac.ran.filter((r) => r[1] === '--resampleWidth');

beforeEach(() => { mac.dpi = 72; mac.ran = []; callModel.mockClear(); });

describe('the screen picture and the mouse share one set of coordinates', () => {
  it('a picture with two pixels per point is halved before the model sees it', async () => {
    mac.dpi = 144;
    await screenRead('agent-a', {});
    expect(resamples().map((r) => r[2])).toEqual(['1440']);
  });

  it('a picture that already has one pixel per point is left as it is', async () => {
    await screenRead('agent-a', {});
    expect(resamples()).toEqual([]);
  });

  it('a window picture, which nothing clicks on, keeps every pixel', async () => {
    mac.dpi = 144;
    const file = await takeScreenPicture({ windowId: 7 });
    expect(resamples()).toEqual([]);
    fs.rmSync(file!, { force: true });
  });

  it('the model is told where a cut-out region lies on the screen', async () => {
    await screenRead('agent-a', { region: { x: 300, y: 120, width: 200, height: 100 } });
    const asked = JSON.stringify(callModel.mock.calls[0][0]);
    expect(asked).toContain('top-left corner is at [300,120]');
  });
});
