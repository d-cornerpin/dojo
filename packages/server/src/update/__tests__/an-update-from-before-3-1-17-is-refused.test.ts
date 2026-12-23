// ════════════════════════════════════════════════════════════════════════════════
// WHY A BOX OLDER THAN 3.1.17 MUST NOT UPDATE STRAIGHT TO 4.0.
//
// 4.0 no longer carries the repairs for boxes older than 3.1.17, so such a box would be
// stranded by a direct update: it must take the latest 3.5 release first, then update again.
// Every install on a box goes through the one door, `installPlatformTree` (the route and the
// CLI both call it), so the refusal lives there and nowhere else.
//
// Tested here: a live tree at 3.1.16 is refused, with the live tree and the record unchanged;
// a live tree whose package.json carries no version is refused the same way (a version that
// cannot be read cannot be shown to be new enough); a live tree at 3.1.17 installs; and a box
// with no live tree at all (a first install) is never refused.
// ════════════════════════════════════════════════════════════════════════════════
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { makeTree, versionAt } from './safe-install-fixtures.js';
import { installPlatformTree, treeVersion } from '../install-tree.js';

const home = process.env.DOJO_HOME as string;
const dojo = path.join(home, '.dojo');
const platform = path.join(dojo, 'platform');
const marker = path.join(dojo, 'update-state.json');
const staged = path.join(home, 'staged');

const noInstall = async (): Promise<void> => {};

beforeEach(() => {
  fs.rmSync(platform, { recursive: true, force: true });
  fs.rmSync(staged, { recursive: true, force: true });
  for (const n of fs.existsSync(dojo) ? fs.readdirSync(dojo) : []) {
    if (n === 'platform' || n.startsWith('platform.') || n.startsWith('update-state') || n === 'rollback.lock') {
      fs.rmSync(path.join(dojo, n), { recursive: true, force: true });
    }
  }
});

describe('an update from before 3.1.17 is refused', () => {
  it('a live tree at 3.1.16 is refused, and the box is unchanged', async () => {
    makeTree(platform, '3.1.16', { native: true });
    const r = await installPlatformTree({
      dojoDir: dojo, stagedDir: makeTree(staged, '4.0.0', { native: true }), targetVersion: '4.0.0',
      previousVersion: '3.1.16', runInstall: noInstall,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.message).toMatch(/3\.5/);
    expect(r.message).toContain('3.1.16');
    expect(versionAt(platform)).toBe('3.1.16');
    expect(fs.existsSync(marker), 'no update episode was opened').toBe(false);
  });

  it('a live tree whose version could not be read is refused the same way', async () => {
    makeTree(platform, '3.1.16', { native: true });
    fs.writeFileSync(path.join(platform, 'package.json'), JSON.stringify({ name: 'dojo-platform' }));
    const r = await installPlatformTree({
      dojoDir: dojo, stagedDir: makeTree(staged, '4.0.0', { native: true }), targetVersion: '4.0.0',
      previousVersion: null, runInstall: noInstall,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.message).toMatch(/3\.5/);
    expect(r.message).toMatch(/could not be read/);
    expect(treeVersion(platform)).toBeNull();
    expect(fs.existsSync(marker), 'no update episode was opened').toBe(false);
  });

  it('a live tree at 3.1.17 installs', async () => {
    makeTree(platform, '3.1.17', { native: true });
    const r = await installPlatformTree({
      dojoDir: dojo, stagedDir: makeTree(staged, '4.0.0', { native: true }), targetVersion: '4.0.0',
      previousVersion: '3.1.17', runInstall: noInstall,
    });
    expect(r.ok).toBe(true);
    expect(versionAt(platform)).toBe('4.0.0');
    expect(fs.existsSync(marker), 'the episode was recorded').toBe(true);
  });

  it('a box with no live tree installs', async () => {
    const r = await installPlatformTree({
      dojoDir: dojo, stagedDir: makeTree(staged, '4.0.0', { native: true }), targetVersion: '4.0.0',
      previousVersion: null, runInstall: noInstall,
    });
    expect(r.ok).toBe(true);
    expect(versionAt(platform)).toBe('4.0.0');
    expect(fs.existsSync(marker), 'a first install opens no episode').toBe(false);
  });
});
