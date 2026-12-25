// A Drive picture shared by link for a slide is unshared again, however the call ends.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const googleRead = vi.fn();
const googleWrite = vi.fn();
const unshare = vi.fn();
vi.mock('../client.js', () => ({
  googleRead: (...a: unknown[]) => googleRead(...a),
  googleWrite: (...a: unknown[]) => googleWrite(...a),
  // The unshare goes through the door that no agent's stop reaches: (method, url, body, type, account).
  googleSilentFetch: (...a: unknown[]) => unshare(...a),
}));
vi.mock('../activity-log.js', () => ({ logGoogleActivity: vi.fn() }));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: () => ({ account: { id: 'acct-1', email: 'agent@example.com' } }),
}));

const { executeGoogleSlidesTool } = await import('../tools-slides.js');

const run = (name: string, args: Record<string, unknown>) =>
  executeGoogleSlidesTool(name, { presentation_id: 'p1', ...args }, 'agent-1', 'Agent');
beforeEach(() => {
  googleRead.mockReset();
  googleWrite.mockReset().mockResolvedValue({ ok: true, data: { replies: [] } });
  unshare.mockReset().mockResolvedValue({ ok: true, data: null });
});

/** Drive permission calls: the file ids shared, and the ids unshared. */
const touched = (method: string) => [...googleWrite.mock.calls, ...unshare.mock.calls]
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

describe('the link of a picture on a slide', () => {
  const insert = () => {
    googleRead.mockResolvedValue({ ok: true, data: { permissions: [] } });
    googleWrite.mockImplementation(async (_m: string, url: string) => ({ ok: true, data: url.includes('/permissions') ? { id: 'perm-1' } : { replies: [] } }));
    return run('slides_add_image_from_drive', { slide_id: 's1', drive_file_id: 'pic', x_pt: 0, y_pt: 0, width_pt: 10, height_pt: 10 });
  };

  it('is removed with no agent named, so a Stop cannot refuse it', async () => {
    await insert();
    expect(unshare.mock.calls).toEqual([['DELETE', expect.stringContaining('/files/pic/permissions/perm-1'), undefined, undefined, 'acct-1']]);
  });

  it('that Google will not remove is tried twice and then said, with the file id', async () => {
    unshare.mockResolvedValue({ ok: false, error: 'HTTP 500' });
    const out = await insert();
    expect(unshare).toHaveBeenCalledTimes(2);
    expect(out).toContain('image_id');
    expect(out).toContain('WARNING: Drive file pic could not be unshared (HTTP 500)');
  });

  // The removal finds the link and takes it off, or is refused along with the grant.
  it.each([
    ['cut by a Stop', { ok: false, error: 'Stopped: you pressed stop while this was still generating.' }, { ok: true }, 1],
    ['refused by Google', { ok: false, error: 'HTTP 403', status: 403 }, { ok: false, error: 'HTTP 403' }, 2],
  ])('is removed after a grant %s, without a warning', async (_how, grant, removal, deletes) => {
    googleRead.mockResolvedValue({ ok: true, data: { permissions: [] } });
    googleWrite.mockResolvedValue(grant);
    unshare.mockResolvedValue(removal);
    const out = await run('slides_add_image_from_drive', { slide_id: 's1', drive_file_id: 'pic', x_pt: 0, y_pt: 0, width_pt: 10, height_pt: 10 });
    expect(unshare).toHaveBeenCalledTimes(deletes);
    expect(unshare).toHaveBeenCalledWith('DELETE', expect.stringContaining('/files/pic/permissions/anyoneWithLink'), undefined, undefined, 'acct-1');
    expect(out).not.toContain('WARNING');
  });

  it('that Google applies only after a Stop cut the grant is still removed', async () => {
    let shared = false;
    googleRead.mockResolvedValue({ ok: true, data: { permissions: [] } });
    googleWrite.mockImplementation(async () => {
      setTimeout(() => { shared = true; }, 200);
      return { ok: false, error: 'Stopped: you pressed stop while this was still generating.' };
    });
    unshare.mockImplementation(async () => {
      if (!shared) return { ok: false, error: 'Permission not found: anyoneWithLink.' };
      shared = false;
      return { ok: true, data: null };
    });
    await run('slides_add_image_from_drive', { slide_id: 's1', drive_file_id: 'pic', x_pt: 0, y_pt: 0, width_pt: 10, height_pt: 10 });
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(shared).toBe(false);
  });

  it('that is already gone is no warning', async () => {
    unshare.mockResolvedValue({ ok: false, error: 'Permission not found: anyoneWithLink.' });
    expect(await insert()).not.toContain('WARNING');
  });
});
