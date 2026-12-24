// A Drive picture shared by link for a slide is unshared again, however the call ends.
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
beforeEach(() => {
  googleRead.mockReset();
  googleWrite.mockReset().mockResolvedValue({ ok: true, data: { replies: [] } });
});

/** Drive permission calls: the file ids shared, and the ids unshared. */
const touched = (method: string) => googleWrite.mock.calls
  .filter(c => c[0] === method && String(c[1]).includes('/permissions'))
  .map(c => /files\/([^/]+)\//.exec(String(c[1]))?.[1]);
const picture = (id?: string) => ({ kind: 'image_drive', drive_file_id: id, x_pt: 0, y_pt: 0, width_pt: 10, height_pt: 10 });

describe('temporary share links of a built slide', () => {
  it('nothing is shared when a later picture names no file', async () => {
    const out = await run('slides_build_slide', { elements: [picture('a'), picture()] });
    expect(out).toContain('elements[1] (image_drive) is missing drive_file_id');
    expect(googleRead).not.toHaveBeenCalled();
    expect(googleWrite).not.toHaveBeenCalled();
  });

  it('pictures prepared after a failed one are unshared too', async () => {
    googleRead.mockImplementation(async (url: string) => url.includes('/files/bad/')
      ? { ok: false, error: 'no access' }
      : { ok: true, data: { permissions: [] } });
    googleWrite.mockResolvedValue({ ok: true, data: { id: 'perm-1' } });
    const out = await run('slides_build_slide', { elements: [picture('bad'), picture('good')] });
    expect(out).toContain('elements[0] (image_drive)');
    expect(touched('POST')).toEqual(['good']);
    expect(touched('DELETE')).toEqual(['good']);
  });
});
