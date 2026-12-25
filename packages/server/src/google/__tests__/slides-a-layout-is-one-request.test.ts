// A layout makes its slide and everything on it in one request, from the same elements slides_build_slide takes.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../../home.js';

const googleWrite = vi.fn();
vi.mock('../client.js', () => ({
  googleRead: vi.fn(),
  googleWrite: (...a: unknown[]) => googleWrite(...a),
}));
vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: () => ({ account: { id: 'acct-1', email: 'agent@example.com' } }),
}));

const { executeGoogleSlidesTool } = await import('../tools-slides.js');

const image_url = 'https://example.com/a.png';
beforeEach(() => { googleWrite.mockReset().mockResolvedValue({ ok: true, data: { replies: [] } }); });

/** Runs a layout; answers with its result and what its single request put on the slide, in order. */
async function layout(name: string, args: Record<string, unknown>) {
  const result = JSON.parse(await executeGoogleSlidesTool(name, { presentation_id: 'p1', ...args }, 'agent-1', 'Agent'));
  expect(googleWrite).toHaveBeenCalledTimes(1);
  const requests = (googleWrite.mock.calls[0][2] as { requests: Array<Record<string, { objectId: string; text?: string }>> }).requests;
  expect(requests[0].createSlide.objectId).toBe(result.slide_id);
  return {
    result,
    texts: requests.flatMap(r => r.insertText ? [r.insertText.text] : []),
    made: requests.flatMap(r => r.createShape ?? r.createImage ?? []).map(e => e.objectId),
  };
}

describe('a slide layout', () => {
  it.each([
    ['slides_layout_title', { title: 'T', subtitle: 'S' }, ['T', 'S'], ['title_id', 'subtitle_id']],
    ['slides_layout_section', { heading: 'H', subheading: 'S' }, ['H', 'S'], ['heading_id', 'subheading_id']],
    ['slides_layout_content', { title: 'T', bullets: ['a', 'b'], image_url, image_position: 'full' }, ['T', 'a\nb'], ['title_id', 'image_id', 'body_id']],
    ['slides_layout_image', { title: 'T', image_url, caption: 'C' }, ['T', 'C'], ['title_id', 'image_id', 'caption_id']],
  ])('%s is one request, and names every element it made', async (name, args, texts, ids) => {
    const slide = await layout(name, args);
    expect(slide.texts).toEqual(texts);
    expect(slide.made).toEqual(ids.map(id => slide.result[id]));
  });

  it('slides_layout_comparison names the elements of each column', async () => {
    const { result, made } = await layout('slides_layout_comparison', { title: 'T', items: [{ heading: 'A', points: ['x'], image_url }, { heading: 'B' }] });
    const [a, b] = result.item_ids;
    expect(Object.keys(b)).toEqual(['heading_id']);
    expect(made).toEqual([result.title_id, a.heading_id, a.image_id, a.points_id, b.heading_id]);
  });

  it('a column given as plain words is not left empty', async () => {
    const { result, texts } = await layout('slides_layout_two_column', { title: 'T', left: 'Plain words', right: JSON.stringify({ bullets: ['b'] }) });
    expect(texts).toEqual(['T', 'Plain words', 'b']);
    expect(Object.keys(result.left_ids)).toEqual(['text_box_id']);
  });

  const words = { text: 'w' };
  it.each([
    ['slides_layout_two_column', { left: '["a","b"]', right: words }, 'left'],
    ['slides_layout_two_column', { left: words, right: '{"points":["a"]}' }, 'right'],
    ['slides_layout_two_column', { left: { ...words, image_url }, right: words }, 'left'],
    ['slides_layout_two_column', { left: { ...words, points: ['a'] }, right: words }, 'left'],
    ['slides_layout_two_column', { left: { bullets: [] }, right: words }, 'left'],
    ['slides_layout_comparison', { items: [{ heading: 'A' }, { title: 'B', bullets: ['x'] }] }, 'items[1]'],
    ['slides_layout_comparison', { items: [{ heading: 'A', bullets: ['x'] }, { heading: 'B' }] }, 'items[0]'],
  ])('%s refuses %j, whose content it would leave out', async (name, args, where) => {
    const answer = await executeGoogleSlidesTool(name, { presentation_id: 'p1', title: 'T', ...args }, 'agent-1', 'Agent');
    expect(answer).toContain(`Error: ${where} `);
    expect(answer).toContain('image_url');
    expect(googleWrite).not.toHaveBeenCalled();
  });

  it('a column given as a bare number is its text', async () => {
    const { texts } = await layout('slides_layout_two_column', { title: 'T', left: '1.50', right: words });
    expect(texts).toEqual(['T', '1.50', 'w']);
  });

  it.each([
    ['slides_layout_comparison', { items: [{ heading: 'A', points: ['KEEP'], image_url }, { heading: 'B' }] }, 'items[0]'],
    ['slides_layout_image', { image_url, image_drive_id: 'd1' }, 'exactly one of image_url or image_drive_id'],
  ])('%s refuses what it has no place for', async (name, args, reason) => {
    const store = path.join(homeDir(), '.dojo', 'data', 'slides_styles.json');
    fs.mkdirSync(path.dirname(store), { recursive: true });
    fs.writeFileSync(store, JSON.stringify({ 'wide-margin': { margin_top_pt: 72 } }));
    expect(await executeGoogleSlidesTool(name, { presentation_id: 'wide-margin', title: 'T', ...args }, 'agent-1', 'Agent')).toContain(reason);
    expect(googleWrite).not.toHaveBeenCalled();
  });
});
