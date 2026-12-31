// Migration import: decrypt, verify, restore and migrate paths.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import type { ExportManifest } from '@dojo/shared';
import Database from 'better-sqlite3';
import { closeDb, getDb } from '../db/connection.js';
import { migrationAheadOfBuild } from '../db/migrations.js';
import { clearSecretsCache, loadSecrets, saveSecrets } from '../config/loader.js';
import { migratePaths } from './path-migration.js';
import { copyTree, PROGRAM_ITEMS } from './fs-copy.js';
import { broadcastProgress } from './export.js';
import { treeSize } from '../update/disk-preflight.js';
import { restartAfterFailedImport, noteBackupStuck, clearImportCard } from './import-recovery.js';
import { putBackOwnBackup, acquireImportLock } from './import-safety.js';
import { runPostMigrationChecks, setLastManifest, type PostMigrationCheck } from './checks.js';
import { createLogger } from '../logger.js';
import { homeDir, DOJO_SET_ASIDE } from '../home.js';
import { PlainError } from '../plain-error.js';

const logger = createLogger('migration-import');

const DOJO_DIR = path.join(homeDir(), '.dojo');
// The new home is built here, beside the live one, and switched in with two renames.
const STAGED_DIR = path.join(homeDir(), '.dojo-import-staged');
// Restores to ~/.cloudflared (mirror of the export's CLOUDFLARED_DIR), outside ~/.dojo.
const CLOUDFLARED_DIR = path.join(homeDir(), '.cloudflared');

// What the scan and the restore cannot do without. Everything else in the file is passed on as it is.
const readableManifest = z.object({
  checksum: z.string(),
  exported_from: z.object({ hostname: z.string(), home_directory: z.string() }),
  contents: z.object({}),
});

// Takes a PATH to the zip. unzipper's seek-based reader pulls only the small manifest.json, so a multi-GB
// export is never read whole (a whole-file read caps at 2^31-1 bytes).
export async function readManifestFromZip(zipPath: string): Promise<ExportManifest> {
  const dir = await (await import('unzipper')).default.Open.file(zipPath);
  const manifestEntry = dir.files.find((f) => f.path === 'manifest.json');
  if (!manifestEntry) {
    throw new PlainError('Invalid export file: no manifest.json found');
  }
  const buf = await manifestEntry.buffer();
  const manifest = JSON.parse(buf.toString('utf-8')) as ExportManifest;
  if (!readableManifest.safeParse(manifest).success) {
    throw new PlainError('Invalid export file: manifest.json is incomplete');
  }
  return manifest;
}

// The wizard's scan step, no mutation: confirm the archive is intact and the password right before touching
// ~/.dojo. Streams payload.enc to a temp file, verifies its sha256, then decrypts a short prefix and checks
// for the "PK" zip header.
export async function verifyArchive(
  zipPath: string,
  password: string,
): Promise<{ manifest: ExportManifest; integrityOk: boolean; passwordOk: boolean }> {
  const manifest = await readManifestFromZip(zipPath);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dojo-verify-'));
  const payloadPath = path.join(tmpDir, 'payload.enc');
  try {
    const outerDir = await (await import('unzipper')).default.Open.file(zipPath);
    const payloadEntry = outerDir.files.find((f) => f.path === 'payload.enc');
    if (!payloadEntry) {
      throw new PlainError('Invalid export file: no encrypted payload found');
    }
    const hash = crypto.createHash('sha256');
    await pipeline(
      payloadEntry.stream(),
      new Transform({ transform(chunk, _enc, cb) { hash.update(chunk); cb(null, chunk); } }),
      fs.createWriteStream(payloadPath),
    );
    const expected = manifest.checksum.replace('sha256:', '');
    const integrityOk = hash.digest('hex') === expected;

    // Cheap password check: decrypt only the first cipher blocks (autopadding off, so the final block is never
    // touched). The right key gives plaintext starting "PK\x03\x04"; a wrong password gives garbage.
    let passwordOk = false;
    if (integrityOk) {
      const header = Buffer.alloc(48);
      const cipherPrefix = Buffer.alloc(64);
      const fd = fs.openSync(payloadPath, 'r');
      try {
        fs.readSync(fd, header, 0, 48, 0);
        fs.readSync(fd, cipherPrefix, 0, 64, 48);
      } finally {
        fs.closeSync(fd);
      }
      const salt = header.subarray(0, 32);
      const iv = header.subarray(32, 48);
      const key = crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256');
      try {
        const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
        decipher.setAutoPadding(false);
        const out = decipher.update(cipherPrefix);
        passwordOk = out.length >= 2 && out[0] === 0x50 && out[1] === 0x4b; // "PK"
      } catch {
        passwordOk = false;
      }
    }
    return { manifest, integrityOk, passwordOk };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}


async function runImport(
  // PATH to the export zip on disk (see readManifestFromZip on why not a Buffer).
  zipPath: string,
  password: string,
  stopServices: () => Promise<void>,
  /** Opens the restored data and runs its database changes before the commit; after a failure, the old data. */
  restartServices: () => Promise<void>,
  /** Read at the moment of the swap, so a password changed while the import ran is the one kept. */
  currentAuth?: () => { passwordHash: string | null; jwtSecret: string },
  /** Called when a failed import's data is back and services restarted: resumes the agents it stopped. */
  resumeAfterFailure?: () => void,
): Promise<{ manifest: ExportManifest; checks: PostMigrationCheck[] }> {
  // The whole pipeline streams (unzipper, streaming crypto, intermediates on disk in tmpDir): a multi-GB
  // export is never held in one Buffer.

  broadcastProgress('manifest', 5, 'Reading manifest...');
  const manifest = await readManifestFromZip(zipPath);
  logger.info('Import started', {
    from: manifest.exported_from.hostname,
    agents: manifest.contents.agents_count,
    techniques: manifest.contents.techniques_count,
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dojo-import-'));
  const extractRoot = path.join(tmpDir, 'extracted');

  // Only the backup THIS run makes may be restored on failure: reaching for an older `.dojo-backup-*` from
  // an earlier run would delete the live ~/.dojo.
  let ownBackup: string | null = null;
  let servicesStopped = false; // a failure after stop must put the old tree back and restart onto it

  try {
    // Stream the encrypted payload to disk, hashing as it flows so the checksum needs no buffering.
    broadcastProgress('decrypt', 12, 'Reading encrypted payload...');
    const outerDir = await (await import('unzipper')).default.Open.file(zipPath);
    const payloadEntry = outerDir.files.find((f) => f.path === 'payload.enc');
    if (!payloadEntry) {
      throw new PlainError('Invalid export file: no encrypted payload found');
    }
    const payloadPath = path.join(tmpDir, 'payload.enc');
    const hash = crypto.createHash('sha256');
    await pipeline(
      payloadEntry.stream(),
      new Transform({
        transform(chunk, _enc, cb) {
          hash.update(chunk);
          cb(null, chunk);
        },
      }),
      fs.createWriteStream(payloadPath),
    );

    // Verify the checksum over the full payload.enc bytes (salt+iv+ciphertext).
    broadcastProgress('verify', 22, 'Verifying checksum...');
    const expectedChecksum = manifest.checksum.replace('sha256:', '');
    const actualChecksum = hash.digest('hex');
    if (expectedChecksum !== actualChecksum) {
      throw new PlainError('Archive corrupted: checksum mismatch');
    }
    logger.info('Checksum verified');

    // Stream-decrypt payload.enc to the inner zip. Layout: salt(32) | iv(16) | AES-256-CBC ciphertext.
    broadcastProgress('decrypt', 28, 'Decrypting archive...');
    const header = Buffer.alloc(48);
    const fd = fs.openSync(payloadPath, 'r');
    try {
      fs.readSync(fd, header, 0, 48, 0);
    } finally {
      fs.closeSync(fd);
    }
    const salt = header.subarray(0, 32);
    const iv = header.subarray(32, 48);
    const key = crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256');
    const innerZipPath = path.join(tmpDir, '_inner.zip');
    try {
      const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
      await pipeline(
        fs.createReadStream(payloadPath, { start: 48 }),
        decipher,
        fs.createWriteStream(innerZipPath),
      );
    } catch (err) {
      // Bad PKCS padding at decipher.final() ⇒ wrong password (or corruption).
      throw new PlainError('Wrong password or corrupted archive');
    }
    fs.rmSync(payloadPath, { force: true });

    // Extract the inner zip, streaming each entry to disk.
    broadcastProgress('extract', 35, 'Extracting files...');
    fs.mkdirSync(extractRoot, { recursive: true });
    const innerDir = await (await import('unzipper')).default.Open.file(innerZipPath);
    // Links are made last, so no entry is ever written through one.
    const links: Array<[target: string, dest: string]> = [];
    for (const file of innerDir.files) {
      const dest = path.join(extractRoot, file.path);
      // zip-slip guard: every entry must resolve inside extractRoot.
      if (dest !== extractRoot && !dest.startsWith(extractRoot + path.sep)) {
        throw new Error(`Unsafe path in archive: ${file.path}`);
      }
      if (file.type === 'Directory') {
        fs.mkdirSync(dest, { recursive: true });
        continue;
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const mode = file.externalFileAttributes >>> 16;
      if ((mode & 0o170000) === 0o120000) {
        links.push([(await file.buffer()).toString('utf-8'), dest]);
        continue;
      }
      await pipeline(file.stream(), fs.createWriteStream(dest));
      if (mode & 0o777) fs.chmodSync(dest, mode & 0o777);
    }
    for (const [target, dest] of links) fs.symlinkSync(target, dest);
    fs.rmSync(innerZipPath, { force: true });

    // A database a newer Dojo changed cannot be read by this build: refuse before anything is stopped.
    const snapshot = path.join(extractRoot, 'data', 'dojo.db');
    if (!fs.existsSync(snapshot)) throw new PlainError('This export file holds no database, so there is nothing to restore from it. Nothing was changed.');
    const sdb = new Database(snapshot, { readonly: true });
    let ahead: string | null;
    try { ahead = migrationAheadOfBuild(sdb); } finally { sdb.close(); }
    if (ahead) throw new PlainError(`This export's data holds a change (${ahead}) this version of Dojo does not have, so it cannot read it. Update this Dojo first, then import it. Nothing was changed.`);

    broadcastProgress('services', 45, 'Stopping services...');
    servicesStopped = true;
    await stopServices();

    // Build the whole new home beside the live one, which keeps its program until the swap. The payload mirrors
    // ~/.dojo (minus tools/ and logs/, with a consistent DB snapshot at data/dojo.db). cloudflared/ belongs
    // outside ~/.dojo and waits for the commit; an older export's gws/ and the other Mac's update record are left behind.
    broadcastProgress('database', 60, 'Restoring your Dojo...');
    fs.rmSync(STAGED_DIR, { recursive: true, force: true }); // what a cut-off import left
    fs.mkdirSync(path.join(STAGED_DIR, 'logs'), { recursive: true });
    for (const entry of fs.readdirSync(extractRoot, { withFileTypes: true })) {
      if (entry.name === 'browser-profiles' || entry.name === 'gws' || entry.name === 'cloudflared' || entry.name === 'update-state.json') continue;
      copyTree(path.join(extractRoot, entry.name), path.join(STAGED_DIR, entry.name));
    }

    // This Mac's program (the export leaves it out). Its set-aside builds and voice models are not kept.
    broadcastProgress('config', 80, 'Finalizing configuration...');
    for (const appItem of PROGRAM_ITEMS) {
      const src = path.join(DOJO_DIR, appItem);
      // copyTree keeps the node_modules workspace symlinks intact.
      if (fs.existsSync(src)) copyTree(src, path.join(STAGED_DIR, appItem));
    }

    // Lock down secrets.yaml (restored with the tree).
    const stagedSecrets = path.join(STAGED_DIR, 'secrets.yaml');
    if (fs.existsSync(stagedSecrets)) fs.chmodSync(stagedSecrets, 0o600);

    // Close the database so its file can be replaced.
    closeDb();
    const auth = currentAuth?.();

    broadcastProgress('backup', 82, 'Backing up current Dojo...');
    const backupDir = path.join(path.dirname(DOJO_DIR), `.${DOJO_SET_ASIDE}${Date.now()}`);
    if (fs.existsSync(DOJO_DIR)) {
      fs.renameSync(DOJO_DIR, backupDir);
      ownBackup = backupDir;
    }
    fs.renameSync(STAGED_DIR, DOJO_DIR);
    // Logged after the swap: a log flush between the two renames would make ~/.dojo again.
    if (ownBackup) logger.info('Current dojo backed up', { backupDir });

    broadcastProgress('paths', 85, 'Updating paths for this machine...');
    const oldHome = manifest.exported_from.home_directory;
    const newHome = homeDir();
    const srcCloudflared = path.join(extractRoot, 'cloudflared');
    migratePaths(oldHome, newHome, DOJO_DIR, srcCloudflared);

    // Clear caches so they reload from the restored files.
    clearSecretsCache();

    // Preserve the current session's auth (password and JWT secret) so the user stays logged in.
    if (auth) {
      const restoredSecrets = loadSecrets();
      restoredSecrets.jwt_secret = auth.jwtSecret;
      if (auth.passwordHash) {
        restoredSecrets.dashboard_password_hash = auth.passwordHash;
      }
      saveSecrets(restoredSecrets);
      logger.info('Preserved current session auth in restored secrets');
    }

    recordInRestoredDb(ownBackup);

    broadcastProgress('restart', 90, 'Restarting services...');
    await restartServices();   // from here the import is COMMITTED: nothing below rolls it back; the caller restarts the Dojo onto it
    (await import('../config/platform.js')).clearPlatformConfigCache();   // after the migrations, so a renamed key is not read stale
    clearImportCard();

    // The tunnel setup replaces this Mac's only now that the import cannot roll back. cloudflared refuses
    // world-readable credentials, so the .pem and .json files are set to 0600.
    try {
      if (fs.existsSync(srcCloudflared)) {
        copyTree(srcCloudflared, CLOUDFLARED_DIR);
        for (const f of fs.readdirSync(CLOUDFLARED_DIR)) {
          if (f.endsWith('.pem') || f.endsWith('.json')) fs.chmodSync(path.join(CLOUDFLARED_DIR, f), 0o600);
        }
        logger.info('Cloudflare tunnel config restored');
      }
    } catch (cfErr) { logger.error('Could not restore the Cloudflare tunnel files after a good import', { error: String(cfErr) }); }

    // Post-migration checks (manifest cached first for later re-checks). The import is committed: a failure
    // here is logged, never rolled back.
    if(ownBackup)try{fs.rmSync(path.join(ownBackup,'browser-profiles'),{force:true,recursive:true});}
    catch{logger.warn('Remove old browser sign-ins from the import backup');}
    let checks: PostMigrationCheck[] = [];
    try {
      setLastManifest(manifest);
      broadcastProgress('checks', 95, 'Checking dependencies...');
      checks = await runPostMigrationChecks(manifest);
      broadcastProgress('complete', 100, 'Import complete!');
    } catch (postErr) { logger.error('Post-import checks failed after a good import', { error: String(postErr) }); }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* temp only */ }
    logger.info('Import complete');
    return { manifest, checks };
  } catch (err) {
    if (servicesStopped) { try { closeDb(); } catch { /* already closed */ } } // before the tree under it is swapped
    let stuck: string | null = null; // owner words when the data could not be put back: do NOT restart
    const back = ownBackup && fs.existsSync(ownBackup) ? putBackOwnBackup(fs, DOJO_DIR, ownBackup) : null;
    if (back && !back.ok) { logger.error('Failed to restore backup', { error: back.reason }); stuck = noteBackupStuck(back.backup); }
    stuck ??= await restartAfterFailedImport({ servicesStopped, restartServices });
    if (stuck === null && servicesStopped) { try { resumeAfterFailure?.(); } catch (e) { logger.error('Could not resume the agents a failed import stopped', { error: String(e) }); } }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(STAGED_DIR, { recursive: true, force: true });
    if (stuck !== null) throw Object.assign(new Error(`${err instanceof Error ? err.message : String(err)} ${stuck}`, { cause: err }), { stuck });
    throw err;
  }
}

/** One import at a time: a second one is refused (ImportAlreadyRunningError) before it touches anything. */
export async function performImport(...args: Parameters<typeof runImport>): ReturnType<typeof runImport> {
  const release = acquireImportLock(fs, path.join(homeDir(), '.dojo-import.lock'));
  try { return await runImport(...args); } finally { release(); }
}


/** Opens the restored database directly (the main connection is closed): setup is done, and where the old copy went. */
function recordInRestoredDb(oldCopy: string | null): void {
  const db = new Database(path.join(DOJO_DIR, 'data', 'dojo.db'));
  try {
    db.pragma('journal_mode = WAL');
    const put = db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)');
    put.run('setup_completed', 'true');
    if (oldCopy) put.run('import_old_copy', JSON.stringify({ path: oldCopy, bytes: treeSize(oldCopy) }));
  } finally {
    db.close();
  }
}

/** The folder the import set aside and its size then, while it is still there. Only a real `.dojo-backup-*`
 *  folder beside the live home qualifies, never a link. */
export function recordedOldCopy(): { path: string; bytes: number } | null {
  const row = getDb().prepare("SELECT value FROM config WHERE key = 'import_old_copy'").get() as { value: string } | undefined;
  let rec: { path?: unknown; bytes?: unknown };
  try { rec = JSON.parse(row?.value ?? 'null') ?? {}; } catch { return null; }
  const p = rec.path;
  if (typeof p !== 'string' || path.dirname(p) !== homeDir() || !path.basename(p).startsWith(`.${DOJO_SET_ASIDE}`)) return null;
  return fs.lstatSync(p, { throwIfNoEntry: false })?.isDirectory() ? { path: p, bytes: Number(rec.bytes) || 0 } : null;
}

/** The owner's "Delete the old copy": removes the recorded folder and its record. Null when there is none. */
export async function deleteOldCopy(): Promise<string | null> {
  const old = recordedOldCopy();
  if (!old) return null;
  await fs.promises.rm(old.path, { recursive: true, force: true });
  getDb().prepare("DELETE FROM config WHERE key = 'import_old_copy'").run();
  return old.path;
}
