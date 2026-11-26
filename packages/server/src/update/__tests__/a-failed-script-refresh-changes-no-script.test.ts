// An update refreshes the maintenance scripts all or nothing: when one new script cannot be written, no
// script on the box changes and no temp file is left; when all can, every one is new. Only GitHub's
// metadata (`fetch`), the download (`curl`, copying a zip built here), `npm` and the restart are stood in for.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../services/watchdog-refresh.js', () => ({ refreshBundledWatchdog: async () => ({ refreshed: false, reason: 'test' }) }));

import { freshDoneDb, doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { makeBox, makeTree, makeTreeWithSteps, type Box } from './safe-install-fixtures.js';

const home = process.env.DOJO_HOME as string;
const dojo = path.join(home, '.dojo');
const scripts = path.join(dojo, 'scripts');
const NAMES = ['lib.sh', 'rollback.sh', 'start.sh'];
const savedPath = process.env.PATH;
let tools: Box;
let restarted: Promise<unknown>;

function release(version: string): void {
  const work = path.join(tools.home, 'zipsrc');
  makeTreeWithSteps(path.join(work, 'dojo-platform', 'platform'), version, ['209_a.sql'], { native: true });
  fs.mkdirSync(path.join(work, 'dojo-platform', 'scripts'), { recursive: true });
  for (const n of NAMES) fs.writeFileSync(path.join(work, 'dojo-platform', 'scripts', n), `# new ${n}\n`);
  execFileSync('zip', ['-qr', path.join(tools.home, 'release.zip'), 'dojo-platform'], { cwd: work });
  fs.writeFileSync(path.join(tools.bin, 'curl'),
    `#!/bin/sh\nwhile [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then cp "${path.join(tools.home, 'release.zip')}" "$2"; shift; fi; shift; done\n`, { mode: 0o755 });
  const digest = createHash('sha256').update(fs.readFileSync(path.join(tools.home, 'release.zip'))).digest('hex');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(String(url).endsWith('.sha256') ? `${digest}  dojo-platform.zip\n` : JSON.stringify({
    tag_name: `v${version}`, assets: [{ name: 'dojo-platform.zip', browser_download_url: 'https://example.invalid/dojo-platform.zip', size: 1000 },
      { name: 'dojo-platform.zip.sha256', browser_download_url: 'https://example.invalid/dojo-platform.zip.sha256', size: 90 }],
  }), { status: 200 })));
}

async function apply(): Promise<{ ok: boolean; error?: string }> {
  const { updateRouter } = await import('../../gateway/routes/update.js');
  const res = await updateRouter.request('/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  return await res.json() as { ok: boolean; error?: string };
}
const scriptText = () => NAMES.map((n) => fs.readFileSync(path.join(scripts, n), 'utf-8'));

beforeEach(() => {
  tools = makeBox('script-refresh-');
  process.env.PATH = `${tools.bin}:${savedPath ?? ''}`;
  restarted = new Promise((resolve) => { vi.spyOn(process, 'exit').mockImplementation(((code?: number) => resolve(code)) as never); });
  for (const n of fs.existsSync(dojo) ? fs.readdirSync(dojo) : []) {
    if (n.startsWith('platform') || n.startsWith('update-state') || n === 'scripts') fs.rmSync(path.join(dojo, n), { recursive: true, force: true });
  }
  makeTree(path.join(dojo, 'platform'), '3.5.0', { native: true });
  fs.mkdirSync(scripts, { recursive: true });
  for (const n of NAMES) fs.writeFileSync(path.join(scripts, n), `# old ${n}\n`);
  freshDoneDb();
  doneDb().exec("CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT); CREATE TABLE _migrations (name TEXT PRIMARY KEY); INSERT INTO _migrations VALUES ('209_a.sql')");
});

afterEach(() => {
  process.env.PATH = savedPath;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(tools.home, { recursive: true, force: true });
});

describe('a failed script refresh changes no script', () => {
  it('one script that cannot be written leaves every old script and no temp file', async () => {
    release('3.6.0');
    const blocker = path.join(scripts, `.start.sh.${process.pid}.tmp`);
    fs.mkdirSync(blocker);
    const r = await apply();
    expect(r.ok, r.error).toBe(true);
    await restarted;
    expect(scriptText()).toEqual(NAMES.map((n) => `# old ${n}\n`));
    expect(fs.readdirSync(scripts).sort()).toEqual([`.start.sh.${process.pid}.tmp`, ...NAMES]);
  }, 120_000);

  it('when every script can be written, every one is new', async () => {
    release('3.6.0');
    const r = await apply();
    expect(r.ok, r.error).toBe(true);
    await restarted;
    expect(scriptText()).toEqual(NAMES.map((n) => `# new ${n}\n`));
    expect(fs.statSync(path.join(scripts, 'rollback.sh')).mode & 0o111).not.toBe(0);
  }, 120_000);
});
