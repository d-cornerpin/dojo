// The uninstaller's own gate (install-steps.sh): a Dojo that still answers after the services were unloaded
// stops the removal and is started again. The whole script never runs in a test: it removes the real app.
import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makeBox, REPO_ROOT } from './safe-install-fixtures.js';

const SCRIPTS = path.join(REPO_ROOT, 'deploy/scripts');
const box = makeBox('uninstall-running-');
afterAll(() => { fs.rmSync(box.home, { recursive: true, force: true }); });

const gate = () => spawnSync('/bin/bash', ['-c',
  `DOJO_DIR="$HOME/.dojo"\nLAUNCH_DIR="$HOME/Library/LaunchAgents"\nsource "${SCRIPTS}/lib.sh"\nsource "${SCRIPTS}/install-steps.sh"\nrefuse_if_still_running && echo MAY_REMOVE`], {
  env: { HOME: box.home, PATH: `${box.bin}:/usr/bin:/bin`, DOJO_PORT: '1', DOJO_STOP_WAIT: '1' }, encoding: 'utf-8', timeout: 20_000,
}).stdout;

describe('uninstall removes nothing while Dojo runs', () => {
  it('refuses while the platform is still up, and lets a stopped one be removed', () => {
    expect(gate()).toContain('so nothing was removed');
    expect(gate()).not.toContain('MAY_REMOVE');
    fs.rmSync(path.join(box.home, 'up'));
    expect(gate()).toContain('MAY_REMOVE');
  });
});
