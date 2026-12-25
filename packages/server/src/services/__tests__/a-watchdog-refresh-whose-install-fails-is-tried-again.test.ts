// The watchdog cannot load without its packages: a refresh whose install fails is not marked done.
import { describe, it, expect, vi, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const npm = { fails: true };
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  // Only the file commands run for real: npm and launchctl are answered here.
  const exec = (command: string, options: object, done: (err: Error | null, out: string, errOut: string) => void): void => {
    if (command.startsWith('launchctl')) return done(null, '', '');
    if (command.startsWith('npm')) {
      const made = path.join((options as { cwd: string }).cwd, 'node_modules');
      fs.mkdirSync(made, { recursive: true });
      return done(npm.fails ? new Error('offline') : null, '', '');
    }
    real.exec(command, options, (err, out, errOut) => done(err, String(out), String(errOut)));
  };
  return { ...real, exec };
});

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'wd-refresh-'));
vi.stubEnv('DOJO_HOME', home);
const installed = path.join(home, '.dojo', 'watchdog');
const bundle = path.join(home, '.dojo', 'platform', 'watchdog-dist');
fs.mkdirSync(installed, { recursive: true });
fs.mkdirSync(path.join(bundle, 'dist'), { recursive: true });
fs.writeFileSync(path.join(bundle, 'package.json'), '{}');
fs.writeFileSync(path.join(bundle, 'watchdog.version'), '4.0.0 abc\n');

const { refreshBundledWatchdog } = await import('../watchdog-refresh.js');

afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe.runIf(process.platform === 'darwin')('a watchdog refresh whose package install fails', () => {
  it('is not marked done, and the next start installs again', async () => {
    fs.mkdirSync(path.join(installed, 'node_modules')); // left half made by an install that was cut off
    expect((await refreshBundledWatchdog()).refreshed).toBe(false);
    expect(fs.existsSync(path.join(installed, 'watchdog.version'))).toBe(false);
    expect(fs.existsSync(path.join(installed, 'node_modules'))).toBe(false);

    npm.fails = false;
    expect((await refreshBundledWatchdog()).refreshed).toBe(true);
    expect(fs.readFileSync(path.join(installed, 'watchdog.version'), 'utf-8')).toBe('4.0.0 abc\n');
  });
});
