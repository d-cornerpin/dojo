// A slide that could not be made leaves none of the pictures it uploaded in the Drive.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const googleRead = vi.fn();
const googleWrite = vi.fn();
vi.mock('../client.js', () => ({
  googleRead: (...a: unknown[]) => googleRead(...a),
  googleWrite: (...a: unknown[]) => googleWrite(...a),
}));
vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: () => ({ account: { id: 'acct-1', email: 'agent@example.com' } }),
}));

const { executeGoogleSlidesTool } = await import('../tools-slides.js');

const place = { x_pt: 0, y_pt: 0, width_pt: 100, height_pt: 100 };
const picture = { kind: 'image_local', file_path: import.meta.filename, ...place };
const build = () => executeGoogleSlidesTool(
  'slides_build_slide',
  { presentation_id: 'p1', elements: [picture, picture, { kind: 'image_drive', drive_file_id: 'given', ...place }] },
  'agent-1', 'Agent',
);
const removed = () => googleWrite.mock.calls.filter(c => c[0] === 'DELETE').map(c => String(c[1]).split('/files/')[1].split('?')[0]);

/** Uploads answer file-1, file-2; `slide` is Google's answer to the slide itself. */
function google(slide: object, secondUpload?: object): void {
  let uploads = 0;
  googleWrite.mockImplementation(async (method: string, url: string) => {
    if (url.includes('/upload/')) return ++uploads === 2 && secondUpload ? secondUpload : { ok: true, data: { id: `file-${uploads}` } };
    return url.includes(':batchUpdate') ? slide : { ok: true, data: null };
  });
}

beforeEach(() => {
  googleWrite.mockReset();
  googleRead.mockReset().mockResolvedValue({ ok: true, data: { permissions: [{ type: 'anyone', role: 'reader' }] } });
});

describe('pictures uploaded for a slide', () => {
  it('are removed when another upload fails', async () => {
    google({ ok: true, data: {} }, { ok: false, error: 'quota', status: 403 });
    expect(await build()).toContain('upload failed: quota');
    expect(removed()).toEqual(['file-1']);
  });

  it('are removed when a picture cannot be shared', async () => {
    google({ ok: true, data: {} });
    googleRead.mockResolvedValue({ ok: false, error: 'no access' });
    expect(await build()).toContain('no access');
    expect(removed()).toEqual(['file-1', 'file-2']);
  });

  it('are removed when Google refuses the slide, and a file the agent named is kept', async () => {
    google({ ok: false, error: 'bad request', status: 400 });
    expect(await build()).toContain('bad request');
    expect(removed()).toEqual(['file-1', 'file-2']);
  });

  it('stay when no answer came back, and when the slide was made', async () => {
    google({ ok: false, error: 'socket hang up' });
    expect(await build()).toContain('socket hang up');
    google({ ok: true, data: {} });
    await build();
    expect(removed()).toEqual([]);
  });
});
