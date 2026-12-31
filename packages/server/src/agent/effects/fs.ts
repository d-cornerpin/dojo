// ════════════════════════════════════════════════════════════════════════════
// THE FILESYSTEM FACADE: the entry that PERFORMS the work the broker decided.
// `agent/brokers/fs.ts` answers *may this agent touch this path?*, this module is
// what touches it: the broker DECIDES, the facade CARRIES, nothing here holds an
// allow list or a rule of its own, every entry asks `requireAuthorized`. The
// shape is deliberately 1:1 with `node:fs`, so a conversion is a rename plus an
// `await`, never a rewrite. Only operations a converted call site uses live
// here: an entry nothing calls is unexercised code pretending to be a lock, and
// categories that convert later bring their own, each with a test that drives it.
// ════════════════════════════════════════════════════════════════════════════

import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { canonicalizeAgentPath, resolveRealPathHardened } from '../path-resolve.js';
import { requireAuthorized, type EffectRequest } from './capability.js';
import { keepBeforeChange } from './kept-versions.js';

/** Both spellings of one path, which is what every fs request carries. */
function spellings(target: fs.PathLike): { path: string; real: string } {
  const raw = typeof target === 'string' ? target : String(target);
  return { path: canonicalizeAgentPath(raw), real: resolveRealPathHardened(raw).path };
}

// Answers with the spellings it checked, so a writer can keep the earlier version
// before it changes the file; callers that only ask stay as they were.
function check(op: Exclude<EffectRequest['op'], 'proc' | 'net'>, target: fs.PathLike): { path: string; real: string } {
  const s = spellings(target);
  requireAuthorized({ op, path: s.path, real: s.real } as EffectRequest);
  return s;
}

// ── Metadata: authorized by ANY grant naming the path ────────────────────────

export function existsSync(target: fs.PathLike): boolean {
  check('fs_stat', target);
  return fs.existsSync(target);
}

export function statSync(target: fs.PathLike): fs.Stats {
  check('fs_stat', target);
  return fs.statSync(target);
}

// ── Reads ───────────────────────────────────────────────────────────────────

export function readFileSync(target: fs.PathLike, encoding: BufferEncoding): string;
export function readFileSync(target: fs.PathLike): Buffer;
export function readFileSync(target: fs.PathLike, encoding?: BufferEncoding): string | Buffer {
  check('fs_read', target);
  return encoding === undefined ? fs.readFileSync(target) : fs.readFileSync(target, encoding);
}

/** A file as a Blob that streams from disk, for an upload too big to hold in memory. */
export function openAsBlob(target: string): Promise<Blob> {
  check('fs_read', target);
  fs.closeSync(fs.openSync(target, 'r'));   // openAsBlob reports an unreadable file only later, and without its reason
  return fs.openAsBlob(target);
}

export function readdirSync(target: fs.PathLike, options: { withFileTypes: true }): fs.Dirent[];
export function readdirSync(target: fs.PathLike): string[];
export function readdirSync(
  target: fs.PathLike,
  options?: { withFileTypes: true },
): string[] | fs.Dirent[] {
  check('fs_read', target);
  return options === undefined ? fs.readdirSync(target) : fs.readdirSync(target, options);
}

// ── Writes ──────────────────────────────────────────────────────────────────

export function writeFileSync(
  target: fs.PathLike,
  data: string | NodeJS.ArrayBufferView,
  options?: fs.WriteFileOptions,
): void {
  keepBeforeChange(check('fs_write', target));
  fs.writeFileSync(target, data, options);
}

/** `mkdir -p` under a path this call is authorized to write. */
export function mkdirSync(target: fs.PathLike, options?: fs.MakeDirectoryOptions): void {
  check('fs_mkdir', target);
  fs.mkdirSync(target, options);
}

/** A copy is a read of the source AND a write of the destination: both asked. A clone where the disk can. */
export function copyFileSync(src: fs.PathLike, dest: fs.PathLike): void {
  check('fs_read', src);
  keepBeforeChange(check('fs_write', dest));
  fs.copyFileSync(src, dest, fs.constants.COPYFILE_FICLONE);
}

// ── Removals ────────────────────────────────────────────────────────────────

export function unlinkSync(target: fs.PathLike): void {
  keepBeforeChange(check('fs_delete', target));
  fs.unlinkSync(target);
}

// WRITE A FILE ATOMICALLY: temp sibling then rename (atomic on one filesystem), so a
// crash never leaves a half file. The error is rethrown unchanged so the caller's own
// message survives; the declared resource is the TARGET, never the temp sibling. The real
// file is replaced, with its mode kept, so a link stays a link and a script stays executable.
export function atomicWriteFileSync(
  target: string,
  data: string,
  encoding: BufferEncoding,
): void {
  const file = check('fs_write', target);
  keepBeforeChange(file);
  const real = file.real;
  const tmpName = `.${path.basename(real)}.patch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
  const tmpPath = path.join(path.dirname(real), tmpName);
  try {
    const mode = fs.statSync(real, { throwIfNoEntry: false })?.mode;
    fs.writeFileSync(tmpPath, data, { encoding, mode });
    if (mode !== undefined) fs.chmodSync(tmpPath, mode);   // the umask may have cut it
    fs.renameSync(tmpPath, real);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }
}

// WRITE THROUGH A `<target>.tmp` SIBLING: the second writer, kept separate from
// `atomicWriteFileSync` on purpose: blending two mechanisms would change one caller's
// behaviour to match the other's, which a relocation may never do.
export function writeFileViaTmpSiblingSync(
  target: string,
  data: string,
  encoding: BufferEncoding,
): void {
  keepBeforeChange(check('fs_write', target));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, data, encoding);
  fs.renameSync(tmp, target);
}

// ── The promises surface, same rules ────────────────────────────────────────
// The two overloaded entries are declared as functions because an object literal
// cannot carry overload signatures, and the overloads keep the 1:1 shape.

async function readFileAsync(target: fs.PathLike, encoding: BufferEncoding): Promise<string>;
async function readFileAsync(target: fs.PathLike): Promise<Buffer>;
async function readFileAsync(target: fs.PathLike, encoding?: BufferEncoding): Promise<string | Buffer> {
  check('fs_read', target);
  return encoding === undefined ? fs.promises.readFile(target) : fs.promises.readFile(target, encoding);
}

async function readdirAsync(target: fs.PathLike, options: { withFileTypes: true }): Promise<fs.Dirent[]>;
async function readdirAsync(target: fs.PathLike): Promise<string[]>;
async function readdirAsync(
  target: fs.PathLike,
  options?: { withFileTypes: true },
): Promise<string[] | fs.Dirent[]> {
  check('fs_read', target);
  return options === undefined ? fs.promises.readdir(target) : fs.promises.readdir(target, options);
}

/** Validate the file before giving Playwright its path. No upload buffer in the agent process. */
export function checkedUpload(target:string) {
  const {real}=check('fs_read',target);
  const stat=fs.statSync(real);
  if (!stat.isFile()) throw Error('Expected a file');
  return {real,size:stat.size};
}

/** Publish complete bytes to a new name without replacing an existing destination. */
export async function createCompleteFile(target:string, data:AsyncIterable<Uint8Array>, signal:AbortSignal):Promise<void> {
  const file=check('fs_write',target);
  const temp=path.join(path.dirname(file.real),'.transfer-'+randomUUID());
  if (fs.lstatSync(file.path, { throwIfNoEntry: false })) throw new Error('Destination already exists');
  const handle=await fs.promises.open(temp,'wx',0o600);
  try {
    try {
      for await (const chunk of data) {
        signal.throwIfAborted();
        await handle.writeFile(chunk, { signal });
      }
    } finally { await handle.close(); }
    signal.throwIfAborted();
    const current=check('fs_write',target);
    if (current.real !== file.real || fs.lstatSync(file.path, { throwIfNoEntry: false })) throw new Error('Destination changed');
    await fs.promises.link(temp,file.real);
  } finally { await fs.promises.unlink(temp).catch(()=>{}); }
}

export const promises = {
  async stat(target: fs.PathLike): Promise<fs.Stats> {
    check('fs_stat', target);
    return fs.promises.stat(target);
  },
  readFile: readFileAsync,
  readdir: readdirAsync,
  /** Open a handle: the authorization is on the OPEN, a handle only touches that path. */
  async open(target: fs.PathLike, flags: string): Promise<fs.promises.FileHandle> {
    const op = flags.startsWith('r') && !flags.includes('+') ? 'fs_read' : 'fs_write';
    const spelled = check(op, target);
    if (op !== 'fs_read') keepBeforeChange(spelled);
    return fs.promises.open(target, flags);
  },
  async writeFile(
    target: fs.PathLike,
    data: string | Uint8Array,
    encoding?: BufferEncoding,
  ): Promise<void> {
    keepBeforeChange(check('fs_write', target));
    return fs.promises.writeFile(target, data, encoding);
  },
  async mkdir(target: fs.PathLike, options?: fs.MakeDirectoryOptions): Promise<void> {
    check('fs_mkdir', target);
    await fs.promises.mkdir(target, options);
  },
  async rename(from: fs.PathLike, to: fs.PathLike): Promise<void> {
    check('fs_write', from);
    keepBeforeChange(check('fs_write', to));
    return fs.promises.rename(from, to);
  },
  async unlink(target: fs.PathLike): Promise<void> {
    keepBeforeChange(check('fs_delete', target));
    return fs.promises.unlink(target);
  },
};
