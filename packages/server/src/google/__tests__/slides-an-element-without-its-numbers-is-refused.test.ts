// An element that does not say where it goes is refused before anything is uploaded or sent.
import { describe, it, expect, vi } from 'vitest';

const googleWrite = vi.fn();
vi.mock('../client.js', () => ({ googleRead: vi.fn(), googleWrite: (...a: unknown[]) => googleWrite(...a) }));
vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: () => ({ account: { id: 'acct-1', email: 'agent@example.com' } }),
}));

const { executeGoogleSlidesTool } = await import('../tools-slides.js');
const build = (element: Record<string, unknown>) =>
  executeGoogleSlidesTool('slides_build_slide', { presentation_id: 'p1', elements: [element] }, 'agent-1', 'Agent');

describe('slides_build_slide', () => {
  it('names the numbers a picture or a line is missing', async () => {
    const picture = await build({ kind: 'image_local', file_path: import.meta.filename, x_pt: 10, y_pt: null, width_pt: 'wide' });
    expect(picture).toContain('elements[0] (image_local) needs a number for y_pt, width_pt, height_pt');
    expect(await build({ kind: 'line', x1_pt: 0, y1_pt: '0', x2_pt: 9 })).toContain('(line) needs a number for y2_pt');
    expect(googleWrite).not.toHaveBeenCalled();
  });
});
