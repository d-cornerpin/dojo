// A layout whose picture fails leaves no empty slide and does not claim a picture it did not place.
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

describe('layout pictures', () => {
  it('no slide is made when the Drive picture cannot be prepared', async () => {
    googleRead.mockResolvedValue({ ok: false, error: 'no access' });
    expect(await run('slides_layout_image', { title: 'T', image_drive_id: 'x' })).toContain('no access');
    expect(await run('slides_layout_two_column', { title: 'T', left: { text: 'a' }, right: { image_drive_id: 'x' } })).toContain('no access');
    expect(googleWrite).not.toHaveBeenCalled();
  });

  it('a title slide says its background picture was not applied', async () => {
    googleRead.mockResolvedValue({ ok: true, data: { slides: [] } });
    googleWrite.mockImplementation(async (...c: unknown[]) => JSON.stringify(c[2]).includes('stretchedPictureFill')
      ? { ok: false, error: 'bad image' }
      : { ok: true, data: {} });
    const out = await run('slides_layout_title', { title: 'T', background_image_url: 'https://example.com/a.png' });
    expect(JSON.parse(out).note).toBe('The background image was not applied: bad image');
  });
});
