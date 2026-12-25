// The update record is what lets the watchdog finish or undo a switch: when it cannot be written, the
// installer leaves the program where it is.
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { installPlatformTree, newInstallWorkDir } from '../install-tree.js';
import { makeTree, treeHash } from './safe-install-fixtures.js';

const dojo = path.join(process.env.DOJO_HOME as string, '.dojo');
const platform = path.join(dojo, 'platform');
const record = path.join(dojo, 'update-state.json');
afterAll(() => { for (const p of [platform, record]) fs.rmSync(p, { recursive: true, force: true }); });

describe('an update that cannot be recorded is not installed', () => {
  it('says so and leaves the program as it was', async () => {
    makeTree(platform, '3.5.0', { native: true });
    fs.mkdirSync(record);   // a folder where the file belongs: every write of the record fails
    const staged = makeTree(path.join(newInstallWorkDir(dojo), 'platform'), '3.6.0', { native: true });
    const before = treeHash(platform);
    const r = await installPlatformTree({
      dojoDir: dojo, stagedDir: staged, targetVersion: '3.6.0', previousVersion: '3.5.0', runInstall: async () => {},
    });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('could not be recorded') });
    expect(treeHash(platform)).toBe(before);
  }, 60_000);
});
