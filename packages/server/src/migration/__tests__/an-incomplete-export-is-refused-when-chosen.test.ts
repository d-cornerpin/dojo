// Choosing a file in the import wizard: an export without what a restore needs is refused in plain words, and an
// older export that lacks the later optional fields is read.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ExportManifest } from '@dojo/shared';
import { createFinalZip } from '../export.js';
import { migrationRouter } from '../../gateway/routes/migration.js';

async function choose(manifest: unknown): Promise<{ ok: boolean; error?: string }> {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'chosen-export-'));
  const payload = path.join(work, 'payload.enc');
  fs.writeFileSync(payload, 'x');
  const zip = path.join(work, 'export.zip');
  await createFinalZip(zip, manifest as ExportManifest, payload);
  const res = await migrationRouter.request('/manifest', { method: 'POST', body: fs.readFileSync(zip) });
  return res.json() as Promise<{ ok: boolean; error?: string }>;
}

describe('the chosen export file', () => {
  it('is refused when its manifest is incomplete, and read when it is only old', async () => {
    expect(await choose({ version: '1.0' })).toEqual({ ok: false, error: 'Invalid export file: manifest.json is incomplete' });
    const old = { checksum: 'sha256:0', exported_from: { hostname: 'box', home_directory: '/old/home' }, contents: { agents_count: 1 } };
    expect(await choose(old)).toEqual({ ok: true, data: old });
  });
});
