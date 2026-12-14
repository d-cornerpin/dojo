// A restore the owner starts from the update screen is recorded as a restore, not as a forward update, so the
// watchdog will not roll the box onto a newer build when the restored one will not start. Only GitHub's
// metadata (`fetch`), the download (`curl`, copying a zip built here), `npm` and the restart are stood in for.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../services/watchdog-refresh.js', () => ({ refreshBundledWatchdog: async () => ({ refreshed: false, reason: 'test' }) }));

import { freshDoneDb, doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { makeBox, makeTree, makeTreeWithSteps, type Box } from './safe-install-fixtures.js';
import { readMarker } from '../../update-state.js';

const home = process.env.DOJO_HOME as string;
const platform = path.join(home, '.dojo', 'platform');
const savedPath = process.env.PATH;
let tools: Box;

/** GitHub offers release `version`; `curl` copies a zip built here. */
function releaseOnGitHub(version: string): void {
  const work = path.join(tools.home, 'zipsrc');
  makeTreeWithSteps(path.join(work, 'dojo-platform', 'platform'), version, ['209_a.sql'], { native: true });
  execFileSync('zip', ['-qr', path.join(tools.home, 'release.zip'), 'dojo-platform'], { cwd: work });
  fs.writeFileSync(path.join(tools.bin, 'curl'),
    `#!/bin/sh\nwhile [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then cp "${path.join(tools.home, 'release.zip')}" "$2"; shift; fi; shift; done\n`, { mode: 0o755 });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    tag_name: `v${version}`, assets: [{ name: 'dojo-platform.zip', browser_download_url: 'https://example.invalid/dojo-platform.zip', size: 1000 }],
  }), { status: 200 })));
}

beforeEach(() => {
  tools = makeBox('restore-phase-');
  process.env.PATH = `${tools.bin}:${savedPath ?? ''}`;
  vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  fs.rmSync(path.join(home, '.dojo'), { recursive: true, force: true });
  makeTree(platform, '3.5.0', { native: true });
  freshDoneDb();
  doneDb().exec("CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT); CREATE TABLE _migrations (name TEXT PRIMARY KEY); INSERT INTO _migrations VALUES ('209_a.sql')");
});

afterEach(() => {
  process.env.PATH = savedPath;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(tools.home, { recursive: true, force: true });
});

describe('a restore from the update screen', () => {
  it('writes the restore phase with the version being restored', async () => {
    releaseOnGitHub('3.4.1');
    const { updateRouter } = await import('../../gateway/routes/update.js');
    const res = await updateRouter.request('/rollback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tag: 'v3.4.1' }) });
    const r = await res.json() as { ok: boolean; error?: string };
    expect(r.ok, r.error).toBe(true);
    const m = readMarker();
    expect(m?.phase).toBe('booting-restore');
    expect(m?.targetVersion).toBe('3.4.1');
  }, 120_000);
});
