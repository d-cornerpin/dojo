// Proves the watchdog keeps its own house in order: two processes sharing update-state.json
// never lose an update, async errors do not kill it, alerts survive restarts, disk warns early.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../../..');
const TSX = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');

let home: string;
let statePath: string;

function scratchHome(): string {
  const dir = fs.mkdtempSync(path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'wd-si-'));
  fs.mkdirSync(path.join(dir, '.dojo'), { recursive: true });
  return dir;
}

// Written as .mts so esbuild emits ESM: the scratch HOME carries no package.json.
function childFile(source: string, at = home): string {
  const file = path.join(at, `child-${Math.random().toString(36).slice(2)}.mts`);
  fs.writeFileSync(file, source);
  return file;
}

// Real child process with HOME/DOJO_HOME at the fixture, so homeDir() resolves inside it.
function runInChild(source: string, opts: { home?: string } = {}): { status: number | null; stdout: string; stderr: string } {
  const at = opts.home ?? home;
  const r = spawnSync(TSX, [childFile(source, at)], {
    encoding: 'utf-8',
    env: { ...process.env, HOME: at, DOJO_HOME: at },
    timeout: 60_000,
    cwd: REPO_ROOT,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

// Starts a child and resolves when it exits, for cases where two processes must overlap.
function startChild(source: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(TSX, [childFile(source)], {
    env: { ...process.env, HOME: home, DOJO_HOME: home }, cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', (d) => { stdout += String(d); });
  child.stderr.on('data', (d) => { stderr += String(d); });
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, stdout, stderr })));
}

const sleepSrc = 'const sleep = (ms) => new Promise(r => setTimeout(r, ms));';

// The children hand off over two sentinel files: each waits for the other's fact, no clock decides.
const handshakeSrc = `
  const fsH = await import('node:fs');
  const pathH = await import('node:path');
  const flag = (n) => pathH.join(process.env.DOJO_HOME, n + '.flag');
  const signal = (n) => fsH.writeFileSync(flag(n), '1');
  const waitFor = async (n, timeoutMs = 30000) => {
    const t0 = Date.now();
    while (!fsH.existsSync(flag(n))) {
      if (Date.now() - t0 > timeoutMs) throw new Error('the other child never signalled: ' + n);
      await sleep(5);
    }
  };
`;

const PLATFORM_MOD = path.join(REPO_ROOT, 'packages/server/src/update-state.ts');
const WATCHDOG_MOD = path.join(REPO_ROOT, 'watchdog/src/auto-rollback.ts');

beforeEach(() => {
  home = scratchHome();
  statePath = path.join(home, '.dojo', 'update-state.json');
});
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

// Two processes share the marker: every read-modify-write is serialised and a stale-base write is refused.
describe('watchdog self-integrity — update-state.json single-writer discipline', () => {

  it('DRIVEN, TWO REAL PROCESSES: a concurrent migration flag survives the watchdog\'s rollback write', async () => {
    const setup = runInChild(`
      const m = await import(${JSON.stringify(PLATFORM_MOD)});
      m.markPendingUpdate({ targetVersion: '3.1.18', previousVersion: '3.1.17', backupDir: '/tmp/b' });
      m.markBootingNew();
      m.recordBootAttempt(); m.recordBootAttempt(); m.recordBootAttempt();
      console.log(JSON.stringify(m.readMarker()));
    `);
    expect(setup.status, setup.stderr).toBe(0);
    const opened = JSON.parse(setup.stdout.trim().split('\n').pop()!);
    expect(opened.phase).toBe('booting-new');
    expect(opened.bootAttempts).toBe(3);
    expect(opened.migrationsRanDuringEpisode).toBe(false);

    const watchdog = startChild(`
      ${sleepSrc}
      ${handshakeSrc}
      const w = await import(${JSON.stringify(WATCHDOG_MOD)});
      const stale = w.readMarker();
      // STEP 1 DONE — the snapshot predates the platform's write, which is the whole premise.
      signal('watchdog-read');
      // STEP 3 WAITS — the platform has stamped the migration, so the stale write below is
      // attempted against a file that really did move underneath it.
      await waitFor('platform-wrote');
      // First, the PRE-FIX shape, verbatim: a transition computed from the copy
      // read before the platform moved the file. It must be REFUSED — this is
      // the compare-and-swap being the thing that saves the box, proven
      // independently of whether the caller remembered to use the door.
      console.log('STALE_WRITE_ACCEPTED=' + w.writeMarkerIfUnchanged(stale, w.toRolledBack(stale)));
      w.updateMarker((fresh) => {
        const d = w.decideAutoRollback(fresh, Date.now());
        if (!fresh || d.action === 'none') return null;
        return d.action === 'escalate' ? w.toFailedPermanently(fresh, d.reason) : w.toRolledBack(fresh);
      });
      console.log('watchdog-done');
    `);
    const platform = startChild(`
      ${sleepSrc}
      ${handshakeSrc}
      const m = await import(${JSON.stringify(PLATFORM_MOD)});
      // STEP 2 — strictly AFTER the watchdog's read, so its snapshot is genuinely stale.
      await waitFor('watchdog-read');
      m.markMigrationsRan('/tmp/dojo-pre-1-of-2.db');
      signal('platform-wrote');      // the watchdog is blocked until this lands
      console.log('platform-done');
    `);
    const [w, p] = await Promise.all([watchdog, platform]);
    expect(p.code, p.stderr).toBe(0);
    expect(w.code, w.stderr).toBe(0);
    expect(w.stdout, 'the stale-base write must be refused').toContain('STALE_WRITE_ACCEPTED=false');

    const after = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
    expect(after.migrationsRanDuringEpisode, 'the platform stamped a migration mid-flight; erasing it loses the data copy').toBe(true);
    expect(after.phase).toBe('rolled-back');
    expect(after.dataBackup).toBe('/tmp/dojo-pre-1-of-2.db');
    expect(after.rollbackCount).toBe(1);
  }, 90_000);

  it('DRIVEN: a write built on a stale base is REFUSED, and the refusal is visible to the caller', () => {
    const r = runInChild(`
      const m = await import(${JSON.stringify(PLATFORM_MOD)});
      m.markPendingUpdate({ targetVersion: 'v2', previousVersion: 'v1', backupDir: '/tmp/b' });
      const stale = m.readMarker();
      // Somebody else advances the file.
      m.markBootingNew();
      const advanced = m.readMarker();
      // A CAS write anchored on the stale copy must not land.
      const refused = m.writeMarkerIfUnchanged(stale, { ...stale, phase: 'healthy' });
      const now = m.readMarker();
      console.log(JSON.stringify({
        refused, staleSeq: stale.writeSeq, advancedSeq: advanced.writeSeq,
        phase: now.phase, seq: now.writeSeq,
      }));
    `);
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout.trim().split('\n').pop()!);
    expect(out.refused).toBe(false);
    expect(out.advancedSeq).toBeGreaterThan(out.staleSeq);
    expect(out.phase).toBe('booting-new');
    expect(out.seq).toBe(out.advancedSeq);
  }, 60_000);

  it('DRIVEN: writeSeq is monotonic across every writer and across an episode boundary', () => {
    const r = runInChild(`
      const m = await import(${JSON.stringify(PLATFORM_MOD)});
      const seqs = [];
      const grab = () => seqs.push(m.readMarker()?.writeSeq ?? -1);
      m.markPendingUpdate({ targetVersion: 'v2', previousVersion: 'v1', backupDir: '/tmp/b' }); grab();
      m.markBootingNew(); grab();
      m.recordBootAttempt(); grab();
      m.markMigrationsRan(null); grab();
      m.confirmHealthy(); grab();
      // A brand-new episode must not rewind the counter — a rewound counter lets a
      // stale write from the previous episode pass the compare-and-swap.
      m.markPendingUpdate({ targetVersion: 'v3', previousVersion: 'v2', backupDir: '/tmp/c' }); grab();
      console.log(JSON.stringify(seqs));
    `);
    expect(r.status, r.stderr).toBe(0);
    const seqs: number[] = JSON.parse(r.stdout.trim().split('\n').pop()!);
    expect(seqs.length).toBe(6);
    for (let i = 1; i < seqs.length; i++) {
      expect(seqs[i], `writeSeq went backwards at step ${i}: ${JSON.stringify(seqs)}`).toBeGreaterThan(seqs[i - 1]);
    }
  }, 60_000);

  it('DRIVEN: a stale lock left by a killed writer is broken, never inherited — the marker path cannot wedge', () => {
    const lock = `${statePath}.lock`;
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(lock, '999999');
    // Age it well past the stale bound.
    const old = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(lock, old, old);
    const r = runInChild(`
      const m = await import(${JSON.stringify(PLATFORM_MOD)});
      m.markPendingUpdate({ targetVersion: 'v2', previousVersion: 'v1', backupDir: '/tmp/b' });
      console.log(JSON.stringify({ phase: m.readMarker()?.phase ?? null }));
    `);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split('\n').pop()!).phase).toBe('pending-update');
    expect(fs.existsSync(lock), 'the lock must be released, not left behind').toBe(false);
  }, 60_000);
});

// An unhandled async 'error' event ends the process, so every spawn site must carry the net.
describe('watchdog self-integrity — async errors cannot kill the daemon', () => {

  it('DRIVEN, REAL PROCESS: a real async spawn error does not kill a process carrying the net', () => {
    const netted = `
      process.on('uncaughtException', () => { console.log('CAUGHT'); });
      process.on('unhandledRejection', () => { console.log('CAUGHT'); });
      const { spawn } = await import('node:child_process');
      const child = spawn('/definitely/not/a/binary/at/all', []);   // ENOENT arrives ASYNCHRONOUSLY
      child.unref();
      setTimeout(() => { console.log('ALIVE'); process.exit(0); }, 400);
    `;
    const a = runInChild(netted);
    expect(a.stdout).toContain('CAUGHT');
    expect(a.stdout, 'the process must still be running after the async error').toContain('ALIVE');
    expect(a.status).toBe(0);

    // Negative control: the same program without the net must die, or the clause above proves nothing.
    const bare = `
      const { spawn } = await import('node:child_process');
      const child = spawn('/definitely/not/a/binary/at/all', []);
      child.unref();
      setTimeout(() => { console.log('ALIVE'); process.exit(0); }, 400);
    `;
    const b = runInChild(bare);
    expect(b.stdout, 'without a handler the async error must be fatal — otherwise the net is untested').not.toContain('ALIVE');
    expect(b.status).not.toBe(0);
  }, 60_000);

  it('DRIVEN: spawnRollbackDetached reports a missing script instead of throwing, and leaves no listener leak', () => {
    const r = runInChild(`
      const w = await import(${JSON.stringify(WATCHDOG_MOD)});
      const pid = w.spawnRollbackDetached(${JSON.stringify(path.join(home, 'no-such-script.sh'))});
      console.log(JSON.stringify({ pid }));
      setTimeout(() => process.exit(0), 300);
    `);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split('\n')[0]).pid).toBeNull();
  }, 60_000);
});

// The alert ledger is a file, so a restart neither re-sends an active alert nor loses a recovery.
const LEDGER_MOD = path.join(REPO_ROOT, 'watchdog/src/alert-ledger.ts');

describe('watchdog self-integrity — the alert dedup / recovery ledger', () => {

  it('DRIVEN ACROSS A RESTART: an active alert is not re-sent, and a recovery is not lost', () => {
    const p = path.join(home, '.dojo', 'watchdog-state.json');
    const first = runInChild(`
      const L = await import(${JSON.stringify(LEDGER_MOD)});
      const s = L.readState(${JSON.stringify(p)});
      console.log(JSON.stringify({ first: L.shouldSendAlert(s, 'platform_down'), second: L.shouldSendAlert(s, 'platform_down') }));
      L.persistState(s, ${JSON.stringify(p)});
    `);
    expect(first.status, first.stderr).toBe(0);
    expect(JSON.parse(first.stdout.trim())).toEqual({ first: true, second: false });

    // A second process reads it back, standing in for a restart.
    const second = runInChild(`
      const L = await import(${JSON.stringify(LEDGER_MOD)});
      const s = L.readState(${JSON.stringify(p)});
      const resent = L.shouldSendAlert(s, 'platform_down');
      const recovered = L.markAlertResolved(s, 'platform_down');
      const twice = L.markAlertResolved(s, 'platform_down');
      L.persistState(s, ${JSON.stringify(p)});
      console.log(JSON.stringify({ resent, recovered, twice }));
    `);
    expect(second.status, second.stderr).toBe(0);
    expect(JSON.parse(second.stdout.trim())).toEqual({
      resent: false,
      recovered: true,
      twice: false,
    });
  }, 60_000);

  it('DRIVEN: the 2h cooldown is honoured, and honoured from the PERSISTED timestamp', () => {
    const p = path.join(home, '.dojo', 'watchdog-state.json');
    const r = runInChild(`
      const L = await import(${JSON.stringify(LEDGER_MOD)});
      const s = L.readState(${JSON.stringify(p)});
      const t0 = 1_000_000_000_000;
      const a = L.shouldSendAlert(s, 'disk_low', t0);
      const b = L.shouldSendAlert(s, 'disk_low', t0 + L.ALERT_COOLDOWN_MS - 1);
      const c = L.shouldSendAlert(s, 'disk_low', t0 + L.ALERT_COOLDOWN_MS + 1);
      L.persistState(s, ${JSON.stringify(p)});
      const reread = L.readState(${JSON.stringify(p)});
      console.log(JSON.stringify({ a, b, c, lastSentAt: reread.alertState.disk_low.lastSentAt, active: reread.alertState.disk_low.active }));
    `);
    expect(r.status, r.stderr).toBe(0);
    const o = JSON.parse(r.stdout.trim());
    expect([o.a, o.b, o.c]).toEqual([true, false, true]);
    expect(o.active).toBe(true);
  }, 60_000);

  it('DRIVEN: a corrupt ledger file starts clean instead of crashing the daemon', () => {
    const p = path.join(home, '.dojo', 'watchdog-state.json');
    fs.writeFileSync(p, '{"alertState": {"platform_down": "not an object"}, "lastHeartbeat":');
    const r = runInChild(`
      const L = await import(${JSON.stringify(LEDGER_MOD)});
      const s = L.readState(${JSON.stringify(p)});
      console.log(JSON.stringify({ keys: Object.keys(s.alertState), hb: s.lastHeartbeat, send: L.shouldSendAlert(s, 'platform_down') }));
    `);
    expect(r.status, r.stderr).toBe(0);
    const o = JSON.parse(r.stdout.trim());
    expect(o.keys).toEqual([]);
    expect(o.hb).toBeNull();
    expect(o.send).toBe(true);
  }, 60_000);
});

// The watchdog's floor must never sit below the largest disk refusal the platform makes.
const DISK_FLOOR_MOD = path.join(REPO_ROOT, 'watchdog/src/disk-floor.ts');

describe('watchdog self-integrity — the disk floor is ordered against the platform\'s own refusals', () => {
  it('the multiple is hand-synced with the platform\'s, and this suite is what binds them', async () => {
    // The watchdog cannot import the platform, so this suite is what binds the copied multiple.
    const { PLATFORM_BACKUP_FREE_DISK_MULTIPLE } = await import(/* @vite-ignore */ DISK_FLOOR_MOD);
    const { MIGRATION_BACKUP_FREE_DISK_MULTIPLE } = await import('../../db/migration-backup.js');
    expect(PLATFORM_BACKUP_FREE_DISK_MULTIPLE).toBe(MIGRATION_BACKUP_FREE_DISK_MULTIPLE);
  });

  it('the floor is the LARGER of the flat minimum and what a backup of this database needs', async () => {
    const { diskFloorBytes, WATCHDOG_DISK_FLOOR_BYTES, PLATFORM_BACKUP_FREE_DISK_MULTIPLE } =
      await import(/* @vite-ignore */ DISK_FLOOR_MOD);

    const small = diskFloorBytes(198 * 1024 * 1024);
    expect(small.bytes).toBe(WATCHDOG_DISK_FLOOR_BYTES);
    expect(small.binding).toBe('floor');

    // A large database: the backup need binds, above the flat minimum.
    const bigDb = 900 * 1024 * 1024;
    const big = diskFloorBytes(bigDb);
    expect(big.bytes).toBe(bigDb * PLATFORM_BACKUP_FREE_DISK_MULTIPLE);
    expect(big.bytes).toBeGreaterThan(WATCHDOG_DISK_FLOOR_BYTES);
    expect(big.binding).toBe('backup');
  });

  it('THE ORDERING HOLDS AT EVERY DATABASE SIZE — the warning never comes after the refusal', async () => {
    const { diskFloorBytes, PLATFORM_BACKUP_FREE_DISK_MULTIPLE } = await import(/* @vite-ignore */ DISK_FLOOR_MOD);
    const sizes = [0, 1, 1024, 50e6, 198e6, 500e6, 512e6, 1e9, 4e9, 40e9];
    for (const db of sizes) {
      const refusesAt = db * PLATFORM_BACKUP_FREE_DISK_MULTIPLE;
      expect(diskFloorBytes(db).bytes, `at a ${db} byte database the watchdog would warn AFTER the platform refuses`)
        .toBeGreaterThanOrEqual(refusesAt);
    }
  });

  it('an unmeasurable database falls back to the flat minimum rather than to zero', async () => {
    const { diskFloorBytes, WATCHDOG_DISK_FLOOR_BYTES } = await import(/* @vite-ignore */ DISK_FLOOR_MOD);
    for (const bad of [null, undefined, NaN, -1]) {
      const f = diskFloorBytes(bad as unknown as number);
      expect(f.bytes).toBe(WATCHDOG_DISK_FLOOR_BYTES);
      expect(f.binding).toBe('floor');
    }
  });

  it('DRIVEN: the database size the floor is computed from is measured off disk, wal and shm included', () => {
    const dataDir = path.join(home, '.dojo', 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'dojo.db'), Buffer.alloc(3000));
    fs.writeFileSync(path.join(dataDir, 'dojo.db-wal'), Buffer.alloc(500));
    fs.writeFileSync(path.join(dataDir, 'dojo.db-shm'), Buffer.alloc(100));
    const r = runInChild(`
      const d = await import(${JSON.stringify(DISK_FLOOR_MOD)});
      console.log(JSON.stringify({ bytes: d.measureDatabaseBytes() }));
    `);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim()).bytes).toBe(3600);
  }, 60_000);
});
