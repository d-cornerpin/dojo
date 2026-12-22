// A share whose source IS the out folder used to find the new share directory inside the folder's
// own listing and copy it into itself level after level until the path was too long. And a share
// whose copy threw part-way left the half-written folder under the out folder forever. Both shapes
// of the same promise live here: the folder being written into is never copied, and a share that
// fails leaves nothing under the out folder.

import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../tunnel.js', () => ({
  getTunnelStatus: () => ({
    enabled: false,
    mode: 'quick',
    status: 'inactive' as const,
    url: null,
    error: null,
    startedAt: null,
    cloudflaredInstalled: false,
  }),
  outsideBase: () => null,
}));

// OUT_DIR is frozen at import from homeDir(), so the throwaway home goes in before the import,
// exactly as the sibling public-share tests do it.
const tmpHome = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'public-share-selfcopy-'));
process.env.DOJO_HOME = tmpHome;

import { createPublicShare, OUT_DIR } from '../public-share.js';

const workDirs: string[] = [];
function freshWorkDir(): string {
  const dir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'share-selfcopy-src-'));
  workDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of workDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('a share of the out folder never copies itself', () => {
  it('sharing the out folder publishes each earlier share once and never nests itself', () => {
    const workDir = freshWorkDir();
    fs.writeFileSync(path.join(workDir, 'first.txt'), 'first-share-file');
    const first = createPublicShare({ sourcePath: workDir });
    expect(fs.existsSync(path.join(OUT_DIR, first.slug, 'first.txt'))).toBe(true);

    const second = createPublicShare({ sourcePath: OUT_DIR });

    // The earlier share came across once, and the new share folder holds nothing named like itself.
    expect(fs.readdirSync(path.join(OUT_DIR, second.slug))).toEqual([first.slug]);
    expect(fs.existsSync(path.join(OUT_DIR, second.slug, first.slug, 'first.txt'))).toBe(true);
    expect(fs.existsSync(path.join(OUT_DIR, second.slug, second.slug))).toBe(false);
  });

  it('a copy that throws part-way leaves no share folder for its slug under the out folder', () => {
    const workDir = freshWorkDir();
    fs.writeFileSync(path.join(workDir, 'a.txt'), 'a');
    fs.writeFileSync(path.join(workDir, 'b.txt'), 'b');
    // The second file copy fails, as a read error or a full disk would.
    const realCopy = fs.copyFileSync;
    let copies = 0;
    vi.spyOn(fs, 'copyFileSync').mockImplementation((...args: Parameters<typeof fs.copyFileSync>) => {
      if (++copies === 2) throw new Error('disk full (test fixture)');
      realCopy(...args);
    });

    const before = fs.existsSync(OUT_DIR) ? fs.readdirSync(OUT_DIR) : [];
    expect(() => createPublicShare({ sourcePath: workDir })).toThrow('disk full (test fixture)');
    expect(fs.readdirSync(OUT_DIR)).toEqual(before);
  });
});
