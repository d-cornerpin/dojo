// The list of versions to go back to holds the box's own channel, however many previews came after the last release.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());

import { freshDoneDb, doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { updateRouter } from '../../gateway/routes/update.js';

afterEach(() => { vi.unstubAllGlobals(); });

describe('the rollback list on a stable box', () => {
  it('shows the newest 15 releases behind forty previews', async () => {
    freshDoneDb();
    doneDb().exec('CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
    const all = [
      ...Array.from({ length: 40 }, (_, i) => ({ tag_name: `v0.0.30-preflight.${40 - i}`, prerelease: true, assets: [] })),
      ...Array.from({ length: 20 }, (_, i) => ({ tag_name: `v0.0.${20 - i}`, prerelease: false, assets: [] })),
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const size = Number(new URL(url).searchParams.get('per_page'));
      return new Response(JSON.stringify(all.slice(0, size)), { status: 200 });
    }));

    const body = await (await updateRouter.request('/releases')).json() as { data: { releases: Array<{ tag: string }> } };
    expect(body.data.releases.map((r) => r.tag)).toEqual(Array.from({ length: 15 }, (_, i) => `v0.0.${20 - i}`));
  });
});
