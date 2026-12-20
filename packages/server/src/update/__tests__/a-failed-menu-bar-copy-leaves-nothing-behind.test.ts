// A copy that fails partway leaves no hidden half-copied app in the Applications folder.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { refreshMenuBarApp } from '../menu-bar-app.js';

const scratch = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'menu-bar-app-'));
const bin = path.join(scratch, 'bin');
const ran = path.join(scratch, 'ran.log');
const savedPath = process.env.PATH;
let appsDir = '';

/** A stand-in app bundle: one marker file says which release put it here. */
function makeAppBundle(parent: string, marker: string): string {
  const app = path.join(parent, 'DOJO.app');
  fs.mkdirSync(path.join(app, 'Contents'), { recursive: true });
  fs.writeFileSync(path.join(app, 'Contents', 'marker'), marker);
  return app;
}

/** A `pkill`/`open` stand-in that records its argv, the way the update tests put a stand-in `curl` on PATH. */
function standIn(name: string): void {
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $@" >> "${ran}"\n`, { mode: 0o755 });
}

beforeEach(() => {
  fs.rmSync(ran, { force: true });
  fs.rmSync(appsDir, { recursive: true, force: true });
  appsDir = fs.mkdtempSync(path.join(scratch, 'apps-'));
  fs.mkdirSync(bin, { recursive: true });
  standIn('pkill');
  standIn('open');
  fs.writeFileSync(path.join(bin, 'ditto'), '#!/bin/sh\nmkdir -p "$2"\nexit 1\n', { mode: 0o755 });
  process.env.PATH = `${bin}:${savedPath ?? ''}`;
});

afterEach(() => {
  process.env.PATH = savedPath;
});

describe('a failed menu bar copy', () => {
  it('leaves the old app and no hidden copy behind', () => {
    makeAppBundle(appsDir, 'old');
    const newApp = makeAppBundle(fs.mkdtempSync(path.join(scratch, 'release-')), 'new');

    expect(() => refreshMenuBarApp(newApp, appsDir)).not.toThrow();

    expect(fs.readdirSync(appsDir)).toEqual(['DOJO.app']);
    expect(fs.readFileSync(path.join(appsDir, 'DOJO.app', 'Contents', 'marker'), 'utf-8')).toBe('old');
  });
});
