// Proves the platform reads its real version under the runtime it actually runs, in a child
// process outside this test runner, and that an unreadable version is an honest sentinel.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION_UNREADABLE } from '../update.js';
import { getCurrentVersion, versionIsOrderable, compareVersions, authorizeRollbackTarget } from '../update.js';
import { issueLabelsFor, REPORT_ISSUE_LABELS, reportVersion } from '../../../report/issue-body.js';
import { TELEMETRY_WHITELIST, UNRECOGNISED } from '../../../report/telemetry-whitelist.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Six levels up from this folder is the repo root.
const REPO_ROOT = path.resolve(HERE, '..', '..', '..', '..', '..', '..');
const TSX = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');
const CHILD = path.join(HERE, 'the-version-is-read-the-way-an-esm-module-must-read-it-child.ts');

// The one authority this file compares against: the repo's root package.json.
const rootPackage = (): { name: string; version: string } =>
  JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as { name: string; version: string };

let home = '';

beforeEach(() => {
  home = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-version-esm-'));
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

interface ChildAnswer { version: string; runtimeDirname: string; out: string }

// VITEST is deleted so the child is the plain runtime, not a test runner; HOME points at
// the scratch tree, so the real home is never opened.
function runChild(): ChildAnswer {
  const env = { ...process.env, HOME: home, DOJO_HOME: home };
  delete env.VITEST;
  delete env.NODE_ENV;
  const r = spawnSync(TSX, [CHILD], { env, encoding: 'utf8', timeout: 60_000 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  expect(r.status, `the child did not exit cleanly (status ${String(r.status)}, signal `
    + `${String(r.signal)}):\n${out}`).toBe(0);
  const grab = (key: string): string => {
    const m = out.match(new RegExp(`^${key}=(.*)$`, 'm'));
    expect(m, `the child printed no ${key} line:\n${out}`).toBeTruthy();
    return m![1].trim();
  };
  return { version: grab('VERSION'), runtimeDirname: grab('RUNTIME_DIRNAME'), out };
}

// Stage the package.json where an installed platform's manifest lives.
function stageInstalledPlatform(raw: string): void {
  const dir = path.join(home, '.dojo', 'platform');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), raw);
}

// What the child's logger flushed: its durable sink, read after the child exits.
function childLog(): string {
  const f = path.join(home, '.dojo', 'logs', 'dojo.log');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
}

// The version read under the repo's real runtime, in a child process outside this runner.

describe('under the runtime the dev box actually runs', () => {
  it('reads the version in the repo root package.json, and NOT 0.0.0', () => {
    const { version, runtimeDirname, out } = runChild();

    // Control first: if this runtime injected __dirname, the clause below would prove nothing.
    expect(runtimeDirname, 'the child is not running as an ESM module, so it cannot tell us '
      + `anything about the ESM bug:\n${out}`).toBe('undefined');

    const pkg = rootPackage();
    expect(pkg.name, 'the repo root package.json is not the platform manifest this test '
      + 'compares against').toBe('dojo-platform');
    expect(version, `the platform answered ${version} under its own runtime while its manifest `
      + `says ${pkg.version}`).toBe(pkg.version);
    expect(version, 'the swallowed-ReferenceError fallback is back').not.toBe('0.0.0');
  });

  it('answers the SAME version the suite sees — the two runtimes may not disagree', async () => {
    expect(runChild().version, 'the suite and the real runtime read different versions')
      .toBe(getCurrentVersion());
  });
});

// An unreadable version in an installed manifest answers the sentinel, and says so in the log.

describe('a version that cannot be read is said so, in the real runtime', () => {
  it('an installed manifest that declares no version answers the SENTINEL, not 0.0.0', () => {
    stageInstalledPlatform(JSON.stringify({ name: 'dojo-platform' }));
    const { version, out } = runChild();
    expect(version, `the old \`pkg.version ?? '0.0.0'\` is back:\n${out}`).toBe(VERSION_UNREADABLE);
    // The reason is read from the child's durable log sink, after the child exited.
    const log = childLog();
    expect(log, `nothing was logged about a version the platform could not read:\n${out}`)
      .toContain('cannot read its own version');
    expect(log, 'the log does not say WHICH manifest could not answer').toContain('declares no version');
  });

  it('an installed manifest that will not parse answers the SENTINEL and names the failure', () => {
    stageInstalledPlatform('{ this is not json');
    const { version, out } = runChild();
    expect(version, `a corrupt install read as a healthy one:\n${out}`).toBe(VERSION_UNREADABLE);
    expect(childLog(), 'a manifest that would not parse was swallowed')
      .toContain('could not be read');
  });

  it('...and the POSITIVE CONTROL: an installed manifest that DOES declare one is believed', () => {
    // Positive control: without it, returning the sentinel always would pass every arm above.
    stageInstalledPlatform(JSON.stringify({ name: 'dojo-platform', version: '9.9.9' }));
    const { version } = runChild();
    expect(version, 'the installed platform manifest is no longer the first authority').toBe('9.9.9');
    expect(version).not.toBe(rootPackage().version);
  });
});

// No report or telemetry mechanism treats the sentinel as a real version.

describe('the sentinel cannot be mistaken for a version anywhere it travels', () => {
  it('is not semver, so it takes no label, no header stamp and no trailer', async () => {

    expect(issueLabelsFor(VERSION_UNREADABLE), 'the platform would ask a public tracker for a '
      + `label called v${VERSION_UNREADABLE}`).toEqual([...REPORT_ISSUE_LABELS]);
    // Control: the same function does label a real version.
    expect(issueLabelsFor('3.1.28')).toEqual([...REPORT_ISSUE_LABELS, 'v3.1.28']);

    const field = TELEMETRY_WHITELIST.find(f => f.path === 'platform.version');
    expect(field?.pattern, 'platform.version lost the pattern this clause reads').toBeTruthy();
    expect(field!.pattern!.test(VERSION_UNREADABLE), 'the telemetry whitelist would publish the '
      + 'sentinel as though it were a version').toBe(false);
    expect(field!.pattern!.test('3.1.28')).toBe(true);

    // A plausible zeroed version is valid semver, so the pattern admits it: the denied premise.
    expect(field!.pattern!.test('0.0.0'), 'this is why a plausible-looking fallback was '
      + 'expensive — every mechanism above admits it').toBe(true);
  });

  // The readers see the whitelist-substituted value stored in a row, not the raw sentinel.
  it('F8: the value those two readers actually meet is the SUBSTITUTED one, refused as well', async () => {

    expect(UNRECOGNISED, 'the substituted value and the sentinel are the same string, so there '
      + 'is no second path to pin').not.toBe(VERSION_UNREADABLE);

    const rowWith = (version: string) => ({
      telemetry: { report: { schema: 'dojo-telemetry-1' }, platform: { version } },
    } as unknown as Parameters<typeof reportVersion>[0]);

    expect(reportVersion(rowWith(UNRECOGNISED)), 'the substituted value was read back as a '
      + 'version').toBeNull();
    expect(issueLabelsFor(reportVersion(rowWith(UNRECOGNISED)) ?? ''), 'the platform would ask a '
      + `public tracker for a label called v${UNRECOGNISED}`).toEqual([...REPORT_ISSUE_LABELS]);

    expect(reportVersion(rowWith('3.1.28'))).toBe('3.1.28');
    expect(issueLabelsFor(reportVersion(rowWith('3.1.28')) ?? ''))
      .toEqual([...REPORT_ISSUE_LABELS, 'v3.1.28']);
  });
});

// A clamped parse orders the unreadable version equal to a zeroed one; ordering needs its own check.

describe('a version this box cannot read is not ordered against real releases', () => {
  it('F7: the sentinel is not orderable, and `0.0.0` — the old fallback — is', async () => {

    expect(versionIsOrderable(VERSION_UNREADABLE), 'the ordering path cannot tell an unreadable '
      + 'version from a real one').toBe(false);
    expect(versionIsOrderable('0.0.0'), 'the predicate refuses a real version').toBe(true);
    expect(versionIsOrderable('3.1.28')).toBe(true);
    expect(versionIsOrderable('3.1.28-preflight.4')).toBe(true);

    // The clamp is pinned: the sentinel compares equal to the zeroed version, premise above holds.
    expect(compareVersions(VERSION_UNREADABLE, '0.0.0'), 'the clamp is gone, so this section is '
      + 'pinning a premise that no longer holds').toBe(0);
  });

  it('F7: the rollback door REFUSES rather than guessing a direction it cannot know', async () => {

    const refused = authorizeRollbackTarget('v3.1.20', VERSION_UNREADABLE);
    expect(refused.ok, 'the rollback door accepted a target it could not order against the '
      + 'installed version').toBe(false);
    expect(!refused.ok && refused.error, 'the refusal does not say the box cannot read its own '
      + 'version').toMatch(/cannot read its own installed version/);
    expect(!refused.ok && refused.error).toContain('refused rather than guessed');

    const allowed = authorizeRollbackTarget('v3.1.20', '3.1.28');
    expect(allowed.ok, 'a genuine rollback was refused').toBe(true);
    expect(allowed.ok && allowed.targetVersion).toBe('3.1.20');
    expect(authorizeRollbackTarget('v3.1.30', '3.1.28').ok).toBe(false);
  });
});
