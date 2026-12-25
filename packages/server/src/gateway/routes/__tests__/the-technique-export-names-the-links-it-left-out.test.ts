// An export tells the person which links and which files outside the folder it left out, through response headers
// the dashboard turns into toasts. No header when nothing was left out.
import { describe, it, expect, vi } from 'vitest';
import { Readable } from 'node:stream';

const exp = vi.hoisted(() => ({ skippedLinks: [] as string[], missingFiles: [] as string[] }));
vi.mock('../../../techniques/share-export.js', () => ({
  exportTechnique: async () => ({
    stream: Readable.from([Buffer.from('zip')]), filename: 't.dojo.zip', missingFiles: exp.missingFiles, skippedLinks: exp.skippedLinks,
  }),
}));
vi.mock('../../../techniques/store.js', () => ({}));
vi.mock('../../../techniques/versioning.js', () => ({}));
vi.mock('../../../techniques/trainer-agent.js', () => ({}));
vi.mock('../../../techniques/share-import.js', () => ({ importTechnique: vi.fn() }));

import { techniquesRouter } from '../techniques.js';

const post = () => techniquesRouter.request('/t1/export', { method: 'POST' }) as Promise<Response>;

describe('the technique export names the links it left out', () => {
  it('sends the skipped paths in a header', async () => {
    exp.skippedLinks = ['notes/peek.txt', 'a/link'];
    const res = await post();
    const h = res.headers.get('X-Dojo-Export-Skipped-Links');
    expect(h).toBeTruthy();
    expect(JSON.parse(Buffer.from(h!, 'base64').toString('utf-8'))).toEqual(['notes/peek.txt', 'a/link']);
    expect(res.headers.get('Access-Control-Expose-Headers')).toContain('X-Dojo-Export-Skipped-Links');
  });
  it('sends the files outside the folder in a header of their own', async () => {
    exp.missingFiles = ['~/Documents/Plán.pdf'];
    const res = await post();
    expect(JSON.parse(Buffer.from(res.headers.get('X-Dojo-Export-Missing-Files')!, 'base64').toString('utf-8'))).toEqual(exp.missingFiles);
    expect(res.headers.get('Access-Control-Expose-Headers')).toBe('X-Dojo-Export-Missing-Files, X-Dojo-Export-Skipped-Links, Content-Disposition');
  });
  it('sends no header when nothing was skipped', async () => {
    exp.skippedLinks = [];
    exp.missingFiles = [];
    expect((await post()).headers.get('X-Dojo-Export-Skipped-Links')).toBeNull();
  });
});
