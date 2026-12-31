// Public file sharing: agents publish a file (or a small directory tree) to a public URL. Shares live under
// ~/.dojo/out/<slug>/, the slug being a timestamp plus a long random tag so URLs are unguessable in
// practice; the gateway serves /share/<slug>/<file> without auth. The returned URL prefers the active
// Cloudflare tunnel, else falls back to localhost (same machine only).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createLogger } from '../logger.js';
import { outsideBase } from './tunnel.js';
import { homeDir } from '../home.js';
import { canvasMayRead } from './canvas-html.js';
import { resolveRealPathHardened } from '../agent/path-resolve.js';
import { insideFolder } from '../techniques/technique-folder.js';

const logger = createLogger('public-share');

const PORT = parseInt(process.env.DOJO_PORT ?? '3001', 10);
export const OUT_DIR = path.join(homeDir(), '.dojo', 'out');
/** Where the frozen copies behind the download links made for a person live. */
export const LINK_COPIES_DIR = path.join(homeDir(), '.dojo', 'uploads', 'links');

/** A copy of the file as it is now, under its own name (a clone, where the disk can): a link to it never shows a later change. */
export function copyForLink(filePath: string): string {
  const dir = path.join(LINK_COPIES_DIR, crypto.randomUUID());
  fs.mkdirSync(dir, { recursive: true });
  const copy = path.join(dir, path.basename(filePath));
  fs.copyFileSync(filePath, copy, fs.constants.COPYFILE_FICLONE);
  return copy;
}

/** Slug shape: YYYYMMDD-HHMMSS-<32 hex>: the 122 random bits of a download link's id. */
function makeSlug(): string {
  const now = new Date();
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const rand = crypto.randomUUID().replace(/-/g, '');
  return `${date}-${time}-${rand}`;
}

function sanitizeFilename(name: string): string {
  // Strip path separators and dotfiles so an agent cannot name a file `..` or `/etc/passwd`.
  const basename = path.basename(name);
  const cleaned = basename.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'file';
  return cleaned;
}

/** Copies a folder; returns the files left out because the publisher may not open them. */
function copyDirRecursive(src: string, dest: string, mayOpen: (absPath: string) => boolean, shareDir = dest): string[] {
  fs.mkdirSync(dest, { recursive: true });
  const selfReals = new Set([OUT_DIR, shareDir].map((p) => resolveRealPathHardened(p).path));
  const entries = fs.readdirSync(src, { withFileTypes: true });
  const leftOut: string[] = [];
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    // Each file that leaves is asked the share check where it really points (the gate saw only the folder's name),
    // and neither the publish folder nor the folder this share writes into is ever copied into itself.
    if (!canvasMayRead(srcPath) || (entry.isDirectory() && selfReals.has(resolveRealPathHardened(srcPath).path))) {
      logger.warn('Public share: skipped a hidden file inside the shared directory', { file: entry.name });
      continue;
    }
    if (entry.isDirectory()) leftOut.push(...copyDirRecursive(srcPath, destPath, mayOpen, shareDir));
    else if (entry.isFile() && !mayOpen(srcPath)) leftOut.push(srcPath);
    else if (entry.isFile()) fs.copyFileSync(srcPath, destPath);
    // skip symlinks/sockets/etc.
  }
  return leftOut;
}

/** The page a folder's link opens: its own index.html, else its only file, else a written list of its files. */
function startPage(shareDir: string): string {
  if (fs.existsSync(path.join(shareDir, 'index.html'))) return 'index.html';
  const files = fs.readdirSync(shareDir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(shareDir, path.join(e.parentPath, e.name)))
    .filter((f) => !f.split('/').some((part) => part.startsWith('.')))
    .sort();
  if (files.length <= 1) return files[0] ?? 'index.html';
  const text = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const items = files.map((f) => `<li><a href="${f.split('/').map(encodeURIComponent).join('/')}">${text(f)}</a></li>`);
  fs.writeFileSync(path.join(shareDir, 'index.html'),
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><ul>${items.join('')}</ul>`);
  return 'index.html';
}

// ── HTML asset inlining ──
//
// Sharing a single .html file copies each linked local asset (<img src>, <link href>, <script src>, url() in
// inline CSS) into the share directory, so relative refs do not 404 at the public URL. Rules:
//   - http(s)://, data:, mailto:, tel:, sms:, #, //, javascript: are external and left untouched.
//   - Relative refs keep their subdirectory structure under shareDir; the HTML keeps its href.
//   - Absolute filesystem refs are flattened to a sanitized basename in shareDir and the HTML rewritten.
//   - No two sources share a file in the share: a later one with a taken name gets a number.
//   - Path traversal and refs resolving outside shareDir are skipped with a warning.
//   - An asset on the sensitive-files block list is REFUSED: a page may not put a secret at an
//     unauthenticated URL (`__tests__/public-share-assets-sensitive.test.ts` holds this).
//   - An asset the publisher may not open (`mayOpen`) is left out with a warning.
//   - Bounded: at most 200 assets, 50MB total; anything past the cap is skipped with a warning.

const MAX_INLINED_ASSETS = 200;
const MAX_INLINED_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_PER_ASSET_BYTES = 25 * 1024 * 1024;

interface AssetInlineResult {
  rewritten: string;
  copiedCount: number;
  files: string[];
  skippedCount: number;
  notFoundCount: number;
  warnings: string[];
}

function isExternalRef(ref: string): boolean {
  if (ref.length === 0) return true;
  // `file:` is intentionally NOT in this list: file:// URLs are local filesystem refs that browsers render
  // (`<img src="file:///Users/.../foo.png">`), inlined like absolute paths; tryCopyAsset strips the scheme.
  return /^(?:https?:|data:|mailto:|tel:|sms:|#|\/\/|javascript:)/i.test(ref);
}

/** Strip a `file://` (or `file://localhost`) scheme prefix to get the filesystem path, or null. */
function stripFileScheme(ref: string): string | null {
  return ref.match(/^file:\/\/(?:localhost)?(\/.*)$/i)?.[1] ?? null;
}

/** The file name an HTML address spells: percent-decoded, or as written when malformed. */
function decodeRef(ref: string): string {
  try {
    return decodeURIComponent(ref);
  } catch {
    return ref;
  }
}

function rewriteHtmlWithInlinedAssets(htmlPath: string, shareDir: string, mayOpen: (absPath: string) => boolean): AssetInlineResult {
  // A comment is nothing a browser loads: it goes before the scan, so it neither publishes a file nor its path.
  const html = fs.readFileSync(htmlPath, 'utf-8')
    .replace(/(<(script|style)\b[\s\S]*?<\/\2\s*>)|<!--(?:-?>|[\s\S]*?(?:--!?>|$))/gi, (_m, code?: string) => code ?? '');
  const htmlDir = path.dirname(htmlPath);
  const warnings: string[] = [];
  let copiedCount = 0;
  let skippedCount = 0;
  let notFoundCount = 0;
  let totalBytes = 0;
  // Source path to dest relative path: a source referenced twice is copied once, and a taken name is not reused.
  // The page itself holds its own name.
  const copied = new Map<string, string>([[htmlPath, sanitizeFilename(path.basename(htmlPath))]]);
  const reportedMissing = new Set<string>();

  const tryCopyAsset = (ref: string): string | null => {
    if (isExternalRef(ref)) return null;

    // Strip query/fragment ("style.css?v=2") for the filesystem lookup; the rewritten ref keeps the suffix.
    const queryIdx = Math.min(
      ref.indexOf('?') === -1 ? Infinity : ref.indexOf('?'),
      ref.indexOf('#') === -1 ? Infinity : ref.indexOf('#'),
    );
    const refPathOnly = queryIdx === Infinity ? ref : ref.slice(0, queryIdx);
    const refSuffix = queryIdx === Infinity ? '' : ref.slice(queryIdx);

    // file:// URLs are filesystem refs in URL form: treat the stripped path as absolute.
    const fileSchemePath = stripFileScheme(refPathOnly);
    const named = decodeRef(fileSchemePath ?? refPathOnly);
    const treatAsAbsolute = fileSchemePath !== null || path.isAbsolute(named);

    let absSource: string;
    let destRel: string;
    if (treatAsAbsolute) {
      absSource = named;
      destRel = path.basename(named).replace(/[^a-zA-Z0-9._-]/g, '_');
    } else {
      absSource = path.resolve(htmlDir, named);
      destRel = path.normalize(named);
      // Block traversal that escapes the HTML's directory at the source side.
      const relFromHtmlDir = path.relative(htmlDir, absSource);
      if (relFromHtmlDir.startsWith('..') || path.isAbsolute(relFromHtmlDir)) {
        warnings.push(`Skipped asset escaping HTML directory: ${ref}`);
        skippedCount++;
        return null;
      }
    }

    // An asset the page names is served with no sign-in, so it gets the canvas's secret-file check (both
    // spellings, before anything reads it); unlike the canvas, a share may publish files outside the page folder.
    if (!canvasMayRead(path.resolve(absSource))) {
      logger.warn('Public share: skipped a sensitive asset named by the shared page', { ref });
      warnings.push(`Skipped asset that may not leave the Mac: ${ref}`);
      skippedCount++;
      return null;
    }
    if (!mayOpen(path.resolve(absSource))) {
      warnings.push(`Skipped asset you may not open: ${ref}`);
      skippedCount++;
      return null;
    }

    // A relative address stays as the page wrote it, unless the copy sits under another name.
    const linkTo = (dest: string): string | null =>
      !treatAsAbsolute && dest === path.normalize(named) ? null : dest.split('/').map(encodeURIComponent).join('/') + refSuffix;

    const already = copied.get(absSource);
    if (already !== undefined) return linkTo(already);
    if (copiedCount >= MAX_INLINED_ASSETS) {
      warnings.push(`Skipped: hit max ${MAX_INLINED_ASSETS} inlined assets`);
      skippedCount++;
      return null;
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(absSource);
    } catch {
      // Asset missing on disk: a template placeholder or a real bug. Tracked and surfaced in the result so the
      // user sees "8 missing" instead of silence.
      if (!reportedMissing.has(absSource)) {
        reportedMissing.add(absSource);
        notFoundCount++;
        if (warnings.length < 20) {
          warnings.push(`Asset not found on disk: ${ref}`);
        }
      }
      return null;
    }
    if (!stat.isFile()) return null;
    if (stat.size > MAX_PER_ASSET_BYTES) {
      warnings.push(`Skipped oversized asset (${(stat.size / 1024 / 1024).toFixed(1)}MB): ${ref}`);
      skippedCount++;
      return null;
    }
    if (totalBytes + stat.size > MAX_INLINED_TOTAL_BYTES) {
      warnings.push(`Skipped: hit ${MAX_INLINED_TOTAL_BYTES / 1024 / 1024}MB total cap at ${ref}`);
      skippedCount++;
      return null;
    }

    // Compared without case, as the Mac's disk compares names.
    const taken = new Set([...copied.values()].map((v) => v.toLowerCase()));
    const ext = path.extname(destRel);
    const stem = destRel.slice(0, destRel.length - ext.length);
    for (let n = 2; taken.has(destRel.toLowerCase()); n++) destRel = `${stem}-${n}${ext}`;

    const destAbs = path.join(shareDir, destRel);
    const resolved = path.resolve(destAbs);
    if (!resolved.startsWith(path.resolve(shareDir) + path.sep)) {
      warnings.push(`Skipped asset with dest outside shareDir: ${ref}`);
      skippedCount++;
      return null;
    }

    try {
      fs.mkdirSync(path.dirname(destAbs), { recursive: true });
      fs.copyFileSync(absSource, destAbs);
      copied.set(absSource, destRel);
      copiedCount++;
      totalBytes += stat.size;
      return linkTo(destRel);
    } catch (err) {
      warnings.push(`Failed to copy ${ref}: ${err instanceof Error ? err.message : String(err)}`);
      skippedCount++;
      return null;
    }
  };

  // html attribute refs (src/href) capture the attribute name and the URL; CSS url(...) captures only the URL.
  let rewritten = html;

  rewritten = rewritten.replace(/\b(src|href)\s*=\s*"([^"]*)"/gi, (match, _attr, ref: string) => {
    const newRef = tryCopyAsset(ref);
    return newRef === null ? match : match.replace(`"${ref}"`, `"${newRef}"`);
  });
  rewritten = rewritten.replace(/\b(src|href)\s*=\s*'([^']*)'/gi, (match, _attr, ref: string) => {
    const newRef = tryCopyAsset(ref);
    return newRef === null ? match : match.replace(`'${ref}'`, `'${newRef}'`);
  });
  rewritten = rewritten.replace(/url\(\s*"([^"]*)"\s*\)/gi, (match, ref: string) => {
    const newRef = tryCopyAsset(ref);
    return newRef === null ? match : `url("${newRef}")`;
  });
  rewritten = rewritten.replace(/url\(\s*'([^']*)'\s*\)/gi, (match, ref: string) => {
    const newRef = tryCopyAsset(ref);
    return newRef === null ? match : `url('${newRef}')`;
  });
  rewritten = rewritten.replace(/url\(\s*([^"'\s)][^\s)]*)\s*\)/gi, (match, ref: string) => {
    const newRef = tryCopyAsset(ref);
    return newRef === null ? match : `url(${newRef})`;
  });

  return { rewritten, copiedCount, files: [...copied.keys()].slice(1), skippedCount, notFoundCount, warnings };
}

export interface PublicShareResult {
  url: string;
  slug: string;
  publicPath: string;       // absolute path to the entry file under OUT_DIR
  baseSource: 'tunnel' | 'localhost';
  /** For a single HTML file: counts of linked local assets detected, copied, missing on disk or skipped for safety. */
  inlinedAssets?: {
    copied: number;
    files: string[];
    skipped: number;
    notFound: number;
    warnings: string[];
  };
  /** For a folder: the files in it that the publisher may not open, so they were not copied. */
  leftOut: string[];
}

export interface CreatePublicShareInput {
  /** Absolute path to the file or directory to share. */
  sourcePath: string;
  /** Optional. When sharing a directory, the entry filename to point the URL at. Default: index.html if present, else the only file, else a list of the files. */
  entryFilename?: string;
  /** Which files the publisher may open, asked of each file a page names or a folder holds. Default: every file that may leave the Mac. */
  mayOpen?: (absPath: string) => boolean;
}

export function createPublicShare(input: CreatePublicShareInput): PublicShareResult {
  const src = input.sourcePath;
  if (!path.isAbsolute(src)) {
    throw new Error(`sourcePath must be absolute, got: ${src}`);
  }
  if (!fs.existsSync(src)) {
    throw new Error(`Source does not exist: ${src}`);
  }
  // Layered on purpose: the share_publicly tool gates the agent's request, and this second check belongs to
  // the FUNCTION, so no future caller (route, job) can publish a secret by not knowing about the tool-level gate.
  if (!canvasMayRead(src)) {
    throw new Error(`${src} is a secret file or the Dojo's database and can never be published to a public URL`);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const slug = makeSlug();
  const shareDir = path.join(OUT_DIR, slug);
  fs.mkdirSync(shareDir, { recursive: true });

  const stat = fs.statSync(src);
  let entry: string;
  let inlinedAssets: PublicShareResult['inlinedAssets'];
  let leftOut: string[] = [];
  const mayOpen = input.mayOpen ?? (() => true);

  if (stat.isFile()) {
    entry = sanitizeFilename(path.basename(src));
    const ext = path.extname(src).toLowerCase();
    if (ext === '.html' || ext === '.htm') {
      // For HTML, copy the linked assets in too: only the .html is in shareDir, so relative refs would 404.
      const result = rewriteHtmlWithInlinedAssets(src, shareDir, mayOpen);
      fs.writeFileSync(path.join(shareDir, entry), result.rewritten, 'utf-8');
      inlinedAssets = {
        copied: result.copiedCount,
        files: result.files,
        skipped: result.skippedCount,
        notFound: result.notFoundCount,
        warnings: result.warnings,
      };
    } else {
      fs.copyFileSync(src, path.join(shareDir, entry));
    }
  } else if (stat.isDirectory()) {
    // A share that fails part-way is removed, never left half-published under the out folder.
    const abandonShare = (err: unknown): never => { fs.rmSync(shareDir, { recursive: true, force: true }); throw err; };
    try { leftOut = copyDirRecursive(src, shareDir, mayOpen); } catch (err) { abandonShare(err); }
    if (input.entryFilename) {
      // The folder copy keeps names, so the entry is taken as given, relative to the folder.
      const asked = input.entryFilename;
      entry = path.normalize(path.isAbsolute(asked) ? path.relative(src, asked) : asked);
    } else {
      entry = startPage(shareDir);
    }
    // A share whose every file was held back, or whose named entry was not copied, has no true URL to give.
    const empty = !fs.readdirSync(shareDir, { recursive: true, withFileTypes: true }).some((e) => e.isFile());
    const problem = empty ? `nothing in ${src} could be shared: every file in it is held back`
      : !fs.existsSync(insideFolder(shareDir, entry) ?? '') ? `${entry} was not shared from ${src}` : '';
    if (problem) abandonShare(new Error(problem));
  } else {
    throw new Error(`Unsupported source type (not a file or directory): ${src}`);
  }

  const outside = outsideBase();
  const base = outside ?? `http://localhost:${PORT}`;
  const baseSource: 'tunnel' | 'localhost' = outside ? 'tunnel' : 'localhost';

  const url = `${base}/share/${slug}/${entry.split('/').map(encodeURIComponent).join('/')}`;
  const publicPath = path.join(shareDir, entry);

  logger.info('Public share created', {
    slug, baseSource, sourceType: stat.isFile() ? 'file' : 'directory', entry,
    inlinedAssetsCopied: inlinedAssets?.copied,
    inlinedAssetsSkipped: inlinedAssets?.skipped,
  });

  return { url, slug, publicPath, baseSource, inlinedAssets, leftOut };
}
