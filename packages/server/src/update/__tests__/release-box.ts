// A scratch box on 3.3.3 with release 3.4.0 published on a stand-in GitHub, for the tests that press Update for
// real. Not a test file. The test file itself stubs DOJO_HOME, the checksum check and the watchdog refresh.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { vi } from 'vitest';
import { makeTree } from './safe-install-fixtures.js';

export interface ReleaseBox {
  dojo: string;
  platform: string;
  /** Shell lines the stand-in `curl` and `npm` run first; npm's folder is the prepared program. */
  setUp: (o?: { curl?: string; npm?: string }) => void;
  tearDown: () => Promise<void>;
  /** How often `curl` or `npm` was run. */
  runs: (program: 'curl' | 'npm') => number;
}

export function releaseBox(home: string): ReleaseBox {
  const dojo = path.join(home, '.dojo');
  const platform = path.join(dojo, 'platform');
  const work = path.join(home, 'release');
  const savedPath = process.env.PATH;
  const clean = (): void => {
    for (const n of fs.existsSync(dojo) ? fs.readdirSync(dojo) : []) {
      if (n === 'platform' || n.startsWith('platform.') || n.startsWith('update-state') || n === 'rollback.lock') {
        fs.rmSync(path.join(dojo, n), { recursive: true, force: true });
      }
    }
    fs.rmSync(work, { recursive: true, force: true });
  };
  const program = (name: string, body: string): void => fs.writeFileSync(path.join(work, 'bin', name),
    `#!/bin/sh\necho run >> "${path.join(work, `${name}-runs`)}"\n${body}\n`, { mode: 0o755 });
  return {
    dojo, platform,
    setUp({ curl = '', npm = '' } = {}) {
      clean();
      fs.mkdirSync(path.join(work, 'bin'), { recursive: true });
      makeTree(platform, '3.3.3', { native: true });
      makeTree(path.join(work, 'zipsrc', 'dojo-platform', 'platform'), '3.4.0');
      execFileSync('zip', ['-qr', path.join(work, 'release.zip'), 'dojo-platform'], { cwd: path.join(work, 'zipsrc') });
      program('curl', `${curl}\nwhile [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then cp "${path.join(work, 'release.zip')}" "$2"; shift; fi; shift; done`);
      program('npm', npm);
      process.env.PATH = `${path.join(work, 'bin')}:${savedPath ?? ''}`;
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
        tag_name: 'v3.4.0', name: 'v3.4.0', published_at: '2026-10-17T00:00:00Z', body: '',
        assets: ['dojo-platform.zip', 'dojo-platform.zip.sha256']
          .map((name) => ({ name, browser_download_url: `https://example.invalid/${name}`, size: 1000 })),
      }), { status: 200 })));
    },
    async tearDown() {
      await vi.waitFor(() => { if (fs.readdirSync(dojo).some((n) => n.startsWith('platform.staging-'))) throw new Error('an update is still running'); }, { timeout: 10_000 });
      process.env.PATH = savedPath;
      vi.unstubAllGlobals();
      clean();
    },
    runs(name) {
      try { return fs.readFileSync(path.join(work, `${name}-runs`), 'utf8').trim().split('\n').length; } catch { return 0; }
    },
  };
}
