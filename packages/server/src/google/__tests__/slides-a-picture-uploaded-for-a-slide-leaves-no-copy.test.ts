// A picture uploaded for a slide leaves no copy in the Drive, and a copy that cannot be removed is told.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const googleRead = vi.fn();
const googleWrite = vi.fn();
const remove = vi.fn();
vi.mock('../client.js', () => ({
  googleRead: (...a: unknown[]) => googleRead(...a),
  googleWrite: (...a: unknown[]) => googleWrite(...a),
  // The door that no agent's stop reaches: (method, url, body, type, account).
  googleSilentFetch: (...a: unknown[]) => remove(...a),
}));
vi.mock('../activity-log.js', () => ({ logGoogleActivity: vi.fn() }));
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
const removed = () => remove.mock.calls.map(c => String(c[1]).split('/files/')[1].split('?')[0]);

const insert = () => executeGoogleSlidesTool(
  'slides_add_image_from_local_path',
  { presentation_id: 'p1', slide_id: 's1', file_path: import.meta.filename, ...place },
  'agent-1', 'Agent',
);

/** Uploads answer file-1, file-2; `slide` is Google's answer to the slide itself. */
function google(slide: object, secondUpload?: object, removal: object = { ok: true, data: null }): void {
  let uploads = 0;
  remove.mockReset().mockResolvedValue(removal);
  googleWrite.mockImplementation(async (_method: string, url: string) => {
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

  it('are removed once they are on the slide, and when no answer came back', async () => {
    google({ ok: true, data: {} });
    expect(await build()).not.toContain('WARNING');
    expect(removed()).toEqual(['file-1', 'file-2']);
    google({ ok: false, error: 'socket hang up' });
    expect(await build()).toContain('socket hang up');
    expect(removed()).toEqual(['file-1', 'file-2']);
  });

  it('are removed after a single picture is inserted, and when it cannot be', async () => {
    google({ ok: true, data: {} });
    expect(Object.keys(JSON.parse(await insert()))).toEqual(['image_id']);
    expect(removed()).toEqual(['file-1']);
    google({ ok: false, error: 'bad request', status: 400 });
    expect(await insert()).toContain('bad request');
    expect(removed()).toEqual(['file-1']);
    google({ ok: true, data: {} });
    googleRead.mockResolvedValue({ ok: false, error: 'no access' });
    expect(await insert()).toContain('no access');
    expect(removed()).toEqual(['file-1']);
  });

  it('are removed with no agent named, so a Stop cannot refuse it', async () => {
    google({ ok: false, error: 'Stopped: you pressed stop while this was still generating.' });
    expect(await insert()).not.toContain('WARNING');
    expect(remove.mock.calls).toEqual([['DELETE', expect.stringContaining('/files/file-1?'), undefined, undefined, 'acct-1']]);
  });

  it('are named in the answer when the Drive does not let them go', async () => {
    google({ ok: true, data: {} }, undefined, { ok: false, error: 'forbidden', status: 403 });
    const answer = await build();
    expect(answer).toContain('file file-1) could not be removed (forbidden)');
    expect(answer).toContain('file file-2) could not be removed (forbidden)');
    expect(await insert()).toContain('could not be removed (forbidden)');
  });
});
