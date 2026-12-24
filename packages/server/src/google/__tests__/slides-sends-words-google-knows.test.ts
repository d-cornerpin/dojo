// A Drive video goes out as DRIVE, and a colour that is not hex is refused, not sent as a wrong colour.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const googleRead = vi.fn();
const googleWrite = vi.fn();
vi.mock('../client.js', () => ({
  googleRead: (...a: unknown[]) => googleRead(...a),
  googleWrite: (...a: unknown[]) => googleWrite(...a),
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: () => ({ account: { id: 'acct-1', email: 'agent@example.com' } }),
}));

const { executeGoogleSlidesTool } = await import('../tools-slides.js');

const run = (name: string, args: Record<string, unknown>) =>
  executeGoogleSlidesTool(name, { presentation_id: 'p1', ...args }, 'agent-1', 'Agent');
/** Every Slides request sent, in order. */
const sent = () => googleWrite.mock.calls.flatMap(c => (c[2] as { requests?: Array<Record<string, unknown>> } | undefined)?.requests ?? []);
beforeEach(() => {
  googleRead.mockReset();
  googleWrite.mockReset().mockResolvedValue({ ok: true, data: { replies: [] } });
});

const box = { slide_id: 's1', x_pt: 0, y_pt: 0, width_pt: 10, height_pt: 10 };

describe('words sent to Slides', () => {
  it('a Drive video is named DRIVE', async () => {
    await run('slides_add_video', { ...box, source: 'drive', video_id: 'v' });
    await run('slides_add_video', { ...box, source: 'GOOGLE_DRIVE', video_id: 'v' });
    expect(sent().map(r => (r.createVideo as { source: string }).source)).toEqual(['DRIVE', 'DRIVE']);
  });

  it('a colour name is refused', async () => {
    expect(await run('slides_add_shape', { ...box, shape_type: 'ELLIPSE', fill_color: 'yellow' })).toContain('Invalid hex color: yellow');
    expect(await run('slides_format_text', { element_id: 'e', text_color: 'orange' })).toContain('Invalid hex color: orange');
    expect(googleWrite).not.toHaveBeenCalled();
  });

  it('a colour name in a deck style is refused before the deck is made', async () => {
    const out = await run('slides_create_presentation', { title: 'Plan', style: '{"slide_background_color":"yellow"}' });
    expect(out).toContain('Invalid hex color: yellow');
    expect(googleWrite).not.toHaveBeenCalled();
  });
});
