// mac_control display gives positions its click can use: one pixel per screen point, counted from the screen's corner.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';

const mac = vi.hoisted(() => ({ dpi: 72, refuses: false, ran: [] as string[][] }));
vi.mock('../stop-bound-run.js', () => ({
  runBoundToTheStop: async (program: string, argv: string[]) => {
    mac.ran.push([program, ...argv]);
    if (program === 'screencapture' && mac.refuses) throw Object.assign(new Error('screencapture failed (exited with code 1)'), { status: 1 });
    if (program === 'screencapture') (await import('node:fs')).writeFileSync(argv[argv.length - 1], dotPicture([200, 100]));
    return argv[0] === '-g' ? `/x.png\n  dpiWidth: ${mac.dpi}.000\n  pixelWidth: 2880\n` : '';
  },
}));
const callModel = vi.fn(async (_: unknown) => ({ content: 'a button', stopReason: 'end_turn' }));
vi.mock('../model.js', () => ({ callModel: (p: unknown) => callModel(p) }));
vi.mock('../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ get: () => undefined }) }) }));
vi.mock('../../services/vision-model.js', () => ({
  getEffectiveVisionModel: () => ({ modelId: 'v', apiModelId: 'v', providerId: 'p', source: 'agent' }),
}));

import { dotPicture, screenRead } from '../surface/picture.js';
import { stoppedAgents } from '../shared-state.js';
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

  it('a window picture keeps every pixel', async () => {
    mac.dpi = 144;
    const file = await takeScreenPicture({ windowId: 7 });
    expect(resamples()).toEqual([]);
    fs.rmSync(file!, { force: true });
  });

  it('a capture that macOS refuses is answered with the permission it needs', async () => {
    mac.refuses = true;
    expect(await screenRead('agent-a', {}).finally(() => { mac.refuses = false; })).toMatch(/^Error: Screen read failed: Screenshot capture failed.*Screen & System Audio Recording \(older macOS: Screen Recording\)\.$/);
  });

  it('a place in a cut-out region is given as a place on the screen', async () => {
    const answer = (x: number, y: number) => ({ content: JSON.stringify({ description: 'x', points: [['Save', x, y]] }), stopReason: 'end_turn' });
    callModel.mockResolvedValueOnce(answer(100, 50)).mockResolvedValueOnce(answer(1048, 514)).mockResolvedValueOnce(answer(100, 50));
    const region = { x: 300, y: 120, width: 200, height: 100 };
    await screenRead('agent-a', { region });
    await vi.waitFor(() => expect(callModel).toHaveBeenCalledTimes(2));
    await new Promise((r) => setImmediate(r));
    expect(await screenRead('agent-a', { region })).toContain('Save [400,170]');
  });

  it('a description cut off at its length limit says so', async () => {
    callModel.mockResolvedValueOnce({ content: 'a butt', stopReason: 'length' });
    expect(await screenRead('agent-a', {})).toMatch(/a butt[\s\S]*cut off at its length limit/);
  });

  it('a picture model that hangs is given up on at the time limit', async () => {
    const clock = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort());
    callModel.mockRejectedValueOnce(new Error('aborted'));
    expect(await screenRead('agent-a', {})).toContain('display timed out after 60s');
    clock.mockRestore();
  });

  it('part of an answer, returned after the time limit cut the call, is not passed off as the description', async () => {
    const limit = new AbortController();
    const clock = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(limit.signal);
    callModel.mockImplementationOnce(async () => { limit.abort(); return { content: 'half a butt', stopReason: 'end_turn' }; });
    const said = await screenRead('agent-a', {});
    expect(said).toContain('display timed out after 60s');
    expect(said).not.toContain('half a butt');
    clock.mockRestore();
  });

  it('part of an answer, returned after the user stopped the agent, is not passed off as the description', async () => {
    callModel.mockImplementationOnce(async () => { stoppedAgents.add('agent-a'); return { content: 'half a butt', stopReason: 'end_turn' }; });
    expect(await screenRead('agent-a', {})).not.toContain('half a butt');
    stoppedAgents.delete('agent-a');
  });
});
