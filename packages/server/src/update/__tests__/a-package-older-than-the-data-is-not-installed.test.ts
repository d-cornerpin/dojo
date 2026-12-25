// The installer behind the package and the app's update: a program that lacks the data's last step is
// refused before the swap; the program and the update record are left as they were.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { installPlatformTree, newInstallWorkDir } from '../install-tree.js';
import { makeBox, makeTreeWithSteps, treeHash, versionAt, writeData, type Box } from './safe-install-fixtures.js';

let box: Box;
afterEach(() => { fs.rmSync(box.home, { recursive: true, force: true }); });

async function install(steps: string[]) {
  box = makeBox('older-package-');
  makeTreeWithSteps(box.platform, '3.5.0', ['209_a.sql', '210_b.sql'], { native: 'real' });
  writeData(path.join(box.dojo, 'data', 'dojo.db'), ['209_a.sql', '210_b.sql']);
  const staged = makeTreeWithSteps(path.join(newInstallWorkDir(box.dojo), 'platform'), '3.4.1', steps, { native: 'real' });
  const before = treeHash(box.platform);
  const r = await installPlatformTree({
    dojoDir: box.dojo, stagedDir: staged, targetVersion: '3.4.1', previousVersion: '3.5.0', runInstall: async () => {},
  });
  return { r, before };
}

describe('a package older than the data is not installed', () => {
  it('refuses and says how to go back', async () => {
    const { r, before } = await install(['209_a.sql']);
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/cannot read your data.*Roll Back/) });
    expect(treeHash(box.platform)).toBe(before);
    expect(fs.existsSync(path.join(box.dojo, 'update-state.json'))).toBe(false);
  }, 60_000);

  it('installs an older program that has the data\'s last step', async () => {
    const { r } = await install(['209_a.sql', '210_b.sql']);
    expect(r).toMatchObject({ ok: true });
    expect(versionAt(box.platform)).toBe('3.4.1');
  }, 60_000);
});
