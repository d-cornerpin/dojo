// An update puts the release's menu bar app in place and starts it again, so a menu bar change reaches the owner.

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
  process.env.PATH = `${bin}:${savedPath ?? ''}`;
});

afterEach(() => {
  process.env.PATH = savedPath;
});

describe('an update replaces the menu bar app', () => {
  it('puts the release\'s app in /Applications and starts it again', () => {
    makeAppBundle(appsDir, 'old');
    const newApp = makeAppBundle(fs.mkdtempSync(path.join(scratch, 'release-')), 'new');

    refreshMenuBarApp(newApp, appsDir);

    expect(fs.readFileSync(path.join(appsDir, 'DOJO.app', 'Contents', 'marker'), 'utf-8')).toBe('new');
    expect(fs.readdirSync(appsDir)).toEqual(['DOJO.app']);
    expect(fs.readFileSync(ran, 'utf-8')).toContain('pkill -x DOJO');
    expect(fs.readFileSync(ran, 'utf-8')).toContain(`open -g ${path.join(appsDir, 'DOJO.app')}`);
  });

  it('creates nothing where no app is installed', () => {
    const newApp = makeAppBundle(fs.mkdtempSync(path.join(scratch, 'release-')), 'new');

    refreshMenuBarApp(newApp, appsDir);

    expect(fs.readdirSync(appsDir)).toEqual([]);
    expect(fs.existsSync(ran)).toBe(false);
  });

  it('leaves the old app alone when the release carries no menu bar app', () => {
    makeAppBundle(appsDir, 'old');

    refreshMenuBarApp(path.join(scratch, 'no-such-release', 'DOJO.app'), appsDir);

    expect(fs.readFileSync(path.join(appsDir, 'DOJO.app', 'Contents', 'marker'), 'utf-8')).toBe('old');
    expect(fs.readdirSync(appsDir)).toEqual(['DOJO.app']);
    expect(fs.existsSync(ran)).toBe(false);
  });

  it('leaves an old install it may not write alone', () => {
    const installed = makeAppBundle(appsDir, 'old');
    const newApp = makeAppBundle(fs.mkdtempSync(path.join(scratch, 'release-')), 'new');
    fs.chmodSync(installed, 0o555);

    expect(() => refreshMenuBarApp(newApp, appsDir)).not.toThrow();
    expect(fs.readdirSync(appsDir)).toEqual(['DOJO.app']);
    expect(fs.existsSync(ran)).toBe(false);

    fs.chmodSync(installed, 0o755);
  });
});
