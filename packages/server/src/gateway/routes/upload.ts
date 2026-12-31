import { Hono, type Context } from 'hono';
import { v4 as uuidv4 } from 'uuid';
import { UPLOAD_FILE_CAP_BYTES } from '@dojo/shared';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createLogger } from '../../logger.js';
import { SCREEN_PERMISSION_WORDS, takeScreenPicture } from '../../agent/screen-picture.js';
import { inlineHtmlAssets, canvasMayRead, DISPLAY_CSP } from '../../services/canvas-html.js';
import { renderOfficeToHtml, isOfficeRenderable } from '../../services/office-render.js';
import { routeFailure } from './route-failure.js';
import { insideFolder } from '../../techniques/technique-folder.js';
import { UPLOAD_DIR, agentUploadDir, storeUnder, storedUpload, type UploadedFile } from '../upload-store.js';

const logger = createLogger('upload');

/** The one way a door hands out a file from disk: streamed, never read whole, and answering the single byte range
 *  a player asks for (Safari plays no film or sound without it). */
export async function fileResponse(request: Request, filePath: string, headers: Record<string, string>): Promise<Response> {
  const file = await fs.promises.open(filePath, 'r');
  const { size } = await file.stat();
  // Anything that is not one plain range is answered with the whole file.
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '') ?? [];
  const asked = Boolean(from || to) && !(from && to && Number(to) < Number(from));
  const start = !asked ? 0 : from ? Number(from) : Math.max(size - Number(to), 0);
  const end = asked && from && to ? Math.min(Number(to), size - 1) : size - 1;
  const outside = asked && start >= size;
  const out: Record<string, string> = { ...headers, 'Accept-Ranges': 'bytes', 'Content-Length': String(outside ? 0 : end - start + 1) };
  if (asked) out['Content-Range'] = outside ? `bytes */${size}` : `bytes ${start}-${end}/${size}`;

  let body: ReadableStream | null = null;
  if (request.method !== 'HEAD' && !outside && size > 0) {
    body = Readable.toWeb(file.createReadStream({ start, end })) as unknown as ReadableStream;
  } else {
    await file.close();
  }
  return new Response(body, { status: outside ? 416 : asked ? 206 : 200, headers: out });
}

const CHUNK_SESSION_IDLE_MS = 60 * 60 * 1000;   // sessions auto-expire after 1h idle

// An unfinished chunked upload is named with a sign no stored upload can have (`storeUnder` replaces it).
const UNFINISHED = '~part';

const uploadRouter = new Hono();

// POST /upload/window-picture: a picture of one window, for the quick-chat key. The bytes go back to the
// page, which attaches them through the ordinary upload, so the path carries no agent id.
uploadRouter.post('/window-picture', async (c) => {
  const body = await c.req.json().catch(() => null) as { windowId?: unknown } | null;
  const windowId = body?.windowId;
  if (typeof windowId !== 'number' || !Number.isInteger(windowId) || windowId <= 0) {
    return c.json({ ok: false, error: 'windowId must be a whole number' }, 400);
  }

  let out: string | null = null;
  try {
    out = await takeScreenPicture({ windowId });
    if (!out) return c.json({ ok: false, error: SCREEN_PERMISSION_WORDS }, 409);
    return new Response(await fs.promises.readFile(out), {
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    // The runner rejects when screencapture fails: the same answer as a missing file.
    logger.warn('Window picture failed', { windowId, error: err instanceof Error ? err.message : String(err) });
    return c.json({ ok: false, error: SCREEN_PERMISSION_WORDS }, 409);
  } finally {
    if (out) fs.rmSync(out, { force: true });
  }
});

uploadRouter.post('/:agentId', c => c.json({ ok: false, error: 'Reload this page to send files with the updated Dojo.' }, 410));

// The one way a file is uploaded: in raw pieces, streamed to disk, each under Cloudflare's 100 MB per-request
// cap. POST /upload/start/:agentId {filename, mimeType, size} answers {uploadId}; POST
// /upload/chunk/:agentId/:uploadId/:chunkIndex adds the next piece to the session's unfinished file (in order, one
// at a time). The piece that brings the last declared byte renames the file to its stored name and answers its
// UploadedFile. Idle sessions drop after 1h, and an unfinished file left by a disconnect is removed a week later
// by `removeAbandonedPartFiles`.
interface ChunkSession {
  agentId: string;
  filename: string;
  mimeType: string;
  declaredSize: number;
  partPath: string;
  bytesWritten: number;
  expectedNextChunk: number; // sequential index, 0-based
  writing: boolean;          // a chunk is on its way to disk: no second one until it is there
  lastActivityAt: number;
}

const chunkSessions = new Map<string, ChunkSession>();

function reapStaleChunkSessions(): void {
  const now = Date.now();
  for (const [id, session] of chunkSessions) {
    if (!session.writing && now - session.lastActivityAt > CHUNK_SESSION_IDLE_MS) {
      try { if (fs.existsSync(session.partPath)) fs.unlinkSync(session.partPath); } catch { /* ignore */ }
      chunkSessions.delete(id);
      logger.info('Chunk session expired', { uploadId: id, agentId: session.agentId });
    }
  }
}

// POST /upload/start/:agentId: register a chunked upload session.
uploadRouter.post('/start/:agentId', async (c) => {
  const agentId = c.req.param('agentId');
  // Small files carry the same start metadata in a header and the only piece in the body.
  const header = c.req.header('X-Dojo-File');
  let body: { filename?: string; mimeType?: string; size?: number } | null;
  try { body = header ? JSON.parse(decodeURIComponent(header)) : await c.req.json(); }
  catch { body = null; }
  if (!body?.filename || typeof body.filename !== 'string' || (body.mimeType != null && typeof body.mimeType !== 'string') || typeof body.size !== 'number' || !Number.isSafeInteger(body.size) || body.size < 0) {
    return c.json({ ok: false, error: 'filename and size are required' }, 400);
  }
  if (body.size > UPLOAD_FILE_CAP_BYTES) {
    return c.json({ ok: false, error: `File exceeds ${UPLOAD_FILE_CAP_BYTES / (1024 * 1024 * 1024)}GB limit.` }, 400);
  }

  reapStaleChunkSessions();

  const uploadId = uuidv4();
  // The store picks the name and opens the empty unfinished file so appends have something to write to; a taken name takes the next number.
  const partPath = storeUnder(agentId, body.filename, (p) => fs.writeFileSync(p, '', { flag: 'wx' }), UNFINISHED);
  if (!partPath) return c.json({ ok: false, error: 'invalid path' }, 400);

  chunkSessions.set(uploadId, {
    agentId,
    filename: body.filename,
    mimeType: body.mimeType || 'application/octet-stream',
    declaredSize: body.size,
    partPath,
    bytesWritten: 0,
    expectedNextChunk: 0,
    writing: false,
    lastActivityAt: Date.now(),
  });

  logger.info('Chunk session started', { uploadId, agentId, filename: body.filename, size: body.size });
  if (!header) return c.json({ ok: true, data: { uploadId } });
  try { return await append(c, agentId, uploadId, 0, true); }
  finally {
    const unused = chunkSessions.get(uploadId);
    if (unused) {
      chunkSessions.delete(uploadId);
      await fs.promises.unlink(unused.partPath).catch(() => {});
    }
  }
});

// POST /upload/chunk/:agentId/:uploadId/:chunkIndex: append a chunk.
uploadRouter.post('/chunk/:agentId/:uploadId/:chunkIndex', async (c) => {
  const { agentId, uploadId, chunkIndex } = c.req.param();
  return append(c, agentId, uploadId, Number(chunkIndex), false);
});

async function append(c: Context, agentId: string, uploadId: string, chunkIndex: number, only: boolean) {
  const session = chunkSessions.get(uploadId);
  if (!session || session.agentId !== agentId) {
    return c.json({ ok: false, error: 'Unknown or mismatched uploadId' }, 404);
  }
  if (session.writing) {
    return c.json({ ok: false, error: 'A chunk of this upload is still being written' }, 409);
  }
  if (chunkIndex !== session.expectedNextChunk) {
    return c.json({
      ok: false,
      error: `Out-of-order chunk: got index ${chunkIndex}, expected ${session.expectedNextChunk}`,
    }, 409);
  }

  session.writing = true;
  try {
    if (c.req.header('content-type') !== 'application/octet-stream') {
      return c.json({ ok: false, error: 'This page is from an older version of the Dojo. Reload it, then send the file again.' }, 415);
    }
    const reader = (c.req.raw.body ?? new Blob([]).stream()).getReader();
    const file = await fs.promises.open(session.partPath, fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW);
    let count = 0;
    let written = true; // false from the first write until the last: what a failure must cut back
    try {
      if ((await file.stat()).size !== session.bytesWritten) throw Error('Unfinished file changed');
      written = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (session.bytesWritten + count + value.length > session.declaredSize) {
          return c.json({ ok: false, error: 'Chunk would overshoot declared size' }, 400);
        }
        let offset = 0;
        while (offset < value.length) {
          const { bytesWritten } = await file.write(value, offset, value.length - offset, session.bytesWritten + count);
          if (!bytesWritten) throw Error('Short write');
          offset += bytesWritten;
          count += bytesWritten;
        }
      }
      const expected = session.bytesWritten + count;
      if ((only && expected !== session.declaredSize) || (await file.stat()).size !== expected) throw Error('Incomplete file');
      written = true;
    } finally {
      if (!written) void reader.cancel().catch(() => {});
      reader.releaseLock();
      try {
        if (!written) await file.truncate(session.bytesWritten);
      } finally { await file.close(); }
    }
    session.bytesWritten += count;
    session.expectedNextChunk++;
    session.lastActivityAt = Date.now();
    if (session.bytesWritten < session.declaredSize) {
      return c.json({ ok: true, data: { bytesWritten: session.bytesWritten, nextChunk: session.expectedNextChunk } });
    }

    const finalPath = session.partPath.slice(0, -UNFINISHED.length);
    const end = fs.lstatSync(session.partPath);
    if (!end.isFile() || end.size !== session.declaredSize) throw Error('Unfinished file changed');
    fs.renameSync(session.partPath, finalPath);
    chunkSessions.delete(uploadId);
    const uploaded = { fileId: uuidv4(), ...await storedUpload(finalPath, session.filename, session.mimeType) };
    logger.info('Upload finished', { uploadId, agentId, filename: session.filename, size: uploaded.size, category: uploaded.category });
    return c.json({ ok: true, data: uploaded });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Chunk write failed', { uploadId, chunkIndex, error: msg });
    return c.json({ ok: false, error: `Chunk write failed: ${msg}` }, 500);
  } finally {
    session.writing = false;
  }
}

/** Removes the unfinished file of a chunked upload left unfinished for over a week; every finished upload is kept. */
export function removeAbandonedPartFiles(): void {
  try {
    if (!fs.existsSync(UPLOAD_DIR)) return;
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const agentDir of fs.readdirSync(UPLOAD_DIR, { withFileTypes: true })) {
      if (!agentDir.isDirectory()) continue;
      const dirPath = path.join(UPLOAD_DIR, agentDir.name);
      for (const file of fs.readdirSync(dirPath)) {
        if (!file.endsWith(UNFINISHED)) continue;
        const filePath = path.join(dirPath, file);
        try {
          if (fs.statSync(filePath).mtimeMs < cutoff) fs.unlinkSync(filePath);
        } catch { /* skip */ }
      }
    }
  } catch (err) {
    logger.error('Removing unfinished uploads failed', { error: err instanceof Error ? err.message : String(err) });
  }
}

// GET /file/:agentId/:filename: serve uploaded files (for image preview)
uploadRouter.get('/file/:agentId/:filename', async (c) => {
  const agentId = c.req.param('agentId');
  const filename = c.req.param('filename');
  const agentDir = agentUploadDir(agentId);
  const filePath = agentDir && insideFolder(agentDir, filename);
  if (!filePath) return c.json({ ok: false, error: 'invalid path' }, 400);
  if (!fs.existsSync(filePath)) {
    return c.json({ ok: false, error: 'File not found' }, 404);
  }

  const ext = path.extname(filename).toLowerCase();
  const mimeMap: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.gif': 'image/gif', '.webp': 'image/webp', '.pdf': 'application/pdf',
    '.txt': 'text/plain', '.json': 'application/json',
    '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
  };

  return fileResponse(c.req.raw, filePath, {
    'Content-Type': mimeMap[ext] ?? 'application/octet-stream',
    'Cache-Control': 'private, max-age=86400',
  });
});

// SECURITY: the download route is PUBLIC. `/api/upload/download/` sits in ALWAYS_PUBLIC_PREFIXES
// (gateway/middleware/auth.ts): the unguessable UUID is the whole credential, so anyone holding a link
// reaches it with no token, over the tunnel. It serves MODEL-AUTHORED bytes (every file_write/file_append
// registers itself here) from the same origin as the production dashboard, where the session cookie and
// localStorage token live. Rule: a response may render as a document ONLY if its type cannot carry script.
// Everything else is `attachment`, and script-capable document types are also relabelled
// `application/octet-stream` so a sniffing browser has nothing to latch onto; `X-Content-Type-Options:
// nosniff` closes the third door. Still rendered: raster images, PDF, audio, video and plain text (no script
// runs in the server's origin). SVG keeps `image/svg+xml` but is FORCED to `attachment`: its scripts run
// only as a top-level document, never through <img>, and Content-Disposition does not affect subresource
// loads, so the canvas <img src=inlineUrl> shows it and a tab cannot run it. HTML is fetched, not navigated
// to: CanvasView hands the body to a sandboxed srcDoc iframe.

/** Types that can be rendered inline because they cannot execute script in our origin. */
const INLINE_SAFE_MIME = /^(?:image\/(?:png|jpeg|jpg|gif|webp|bmp|x-icon|vnd\.microsoft\.icon|avif)|application\/pdf|audio\/|video\/|text\/plain)(?:$|;)/i;
const INLINE_SAFE_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.avif',
  '.pdf', '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac',
  '.mp4', '.mov', '.webm', '.mkv', '.txt', '.log',
]);
/** Types a browser will happily run as a document. Never handed out under their own label. */
const SCRIPTABLE_DOC_MIME = /^(?:text\/html|application\/xhtml\+xml|text\/xml|application\/xml|text\/javascript|application\/(?:x-)?javascript|application\/ecmascript)(?:$|;)/i;
const SCRIPTABLE_DOC_EXT = new Set([
  '.html', '.htm', '.xhtml', '.shtml', '.xml', '.xsl', '.xslt',
  '.js', '.mjs', '.cjs', '.jsx', '.htc',
]);

/**
 * Decide the Content-Type + Content-Disposition for a public download.
 * Exported for the regression suite (__tests__/upload-download-headers.test.ts).
 */
export function safeDownloadHeaders(
  mimeType: string | null | undefined,
  ext: string,
  inlineRequested: boolean,
): { contentType: string; disposition: 'inline' | 'attachment' } {
  const mime = (mimeType ?? '').trim();
  const e = ext.toLowerCase();

  // Script-capable documents lose their label as well as their disposition. SVG is the deliberate exception:
  // it keeps its mime so <img> still renders it, and `attachment` stops a top-level navigation.
  const scriptable = SCRIPTABLE_DOC_MIME.test(mime) || SCRIPTABLE_DOC_EXT.has(e);
  if (scriptable) return { contentType: 'application/octet-stream', disposition: 'attachment' };

  const safeToRender = INLINE_SAFE_MIME.test(mime) || INLINE_SAFE_EXT.has(e);
  return {
    contentType: mime || 'application/octet-stream',
    disposition: inlineRequested && safeToRender ? 'inline' : 'attachment',
  };
}

/** The name part of Content-Disposition: a printable ASCII fallback (no second header can be injected) and
 *  the real name percent-encoded, since a header value cannot carry it as it is. */
export function filenameForHeader(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/gu, '_');
  const utf8 = encodeURIComponent(Buffer.from(filename).toString())
    .replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

// GET /download/:fileId: serve any shared file by ID (works through tunnel)
uploadRouter.get('/download/:fileId', async (c) => {
  const fileId = c.req.param('fileId');
  let db;
  try {
    db = (await import('../../db/connection.js')).getDb();
  } catch (err) {
    return routeFailure(c, logger, err, { status: 500, message: 'Database not available' });
  }

  const row = db.prepare('SELECT file_path, filename, mime_type FROM shared_files WHERE id = ?').get(fileId) as {
    file_path: string; filename: string; mime_type: string;
  } | undefined;

  if (!row) {
    return c.json({ ok: false, error: 'This file is not available. Ask for it to be shared again.' }, 404);
  }

  if (!fs.existsSync(row.file_path)) {
    return c.json({ ok: false, error: `File was registered but no longer exists on disk.` /* never leak the absolute file_path to the client */ }, 404);
  }

  // Asked where the path points now: a link registered for a harmless file may since have been repointed.
  if (!canvasMayRead(row.file_path)) {
    return c.json({ ok: false, error: 'This file holds keys, passwords or the Dojo\'s database, so it is never served by a download link.' }, 403);
  }

  // `?inline=1` asks for in-page rendering (Content-Disposition: inline); the right-dock canvas and the
  // attachment chips use it. The disposition rules below decide which types still get it.
  const inline = c.req.query('inline') === '1';
  const ext = path.extname(row.filename).toLowerCase();
  const isHtml = ext === '.html' || ext === '.htm' || row.mime_type === 'text/html';

  const { contentType, disposition } = safeDownloadHeaders(row.mime_type, ext, inline);
  const headers = {
    'Content-Type': contentType,
    'Content-Disposition': `${disposition}; ${filenameForHeader(row.filename)}`,
    // Without this, a browser is free to sniff HTML out of a body we
    // deliberately labelled octet-stream and undo the whole guard.
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': inline && isHtml ? 'no-store' : 'public, max-age=86400',
    ...(isHtml || ext === '.svg' ? { 'Content-Security-Policy': DISPLAY_CSP } : {}),
  };
  if (inline && isHtml) {
    // Inline the HTML's local sibling assets (relative <img>/<link>/url() refs) as data URIs: the canvas
    // cannot resolve filesystem-relative paths. The canvas FETCHES this body into a sandboxed srcDoc iframe
    // (CanvasView.tsx) and never navigates to it, so the disposition can stay `attachment`. The plain
    // download URL serves the file as is.
    return new Response(inlineHtmlAssets(row.file_path), { headers });
  }
  return fileResponse(c.req.raw, row.file_path, headers);
});

// GET /render/:fileId: render a Word/Excel file to HTML for the canvas iframe.
// Office docs are binary OOXML the browser can't display, so we convert them
// server-side (mammoth for .docx, SheetJS for spreadsheets) and serve the HTML.
uploadRouter.get('/render/:fileId', async (c) => {
  const fileId = c.req.param('fileId');
  let db;
  try {
    db = (await import('../../db/connection.js')).getDb();
  } catch (err) {
    return routeFailure(c, logger, err, { status: 500, message: 'Database not available' });
  }

  const row = db.prepare('SELECT file_path, filename FROM shared_files WHERE id = ?').get(fileId) as {
    file_path: string; filename: string;
  } | undefined;
  if (!row) return c.json({ ok: false, error: 'File not found' }, 404);
  if (!fs.existsSync(row.file_path)) return c.json({ ok: false, error: 'File no longer exists on disk' }, 404);

  const html = await renderOfficeToHtml(row.file_path);
  if (html == null) {
    return c.json({ ok: false, error: 'This file type cannot be previewed in the canvas.' }, 415);
  }
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': DISPLAY_CSP,
    },
  });
});

// GET /describe/:fileId: metadata for a shared file, for the right-dock canvas. Authed (returns the on-disk
// path and text content), unlike /download, which is public by unguessable id. Returns the inline and
// download URLs, the file's type and, for text-like files under a size cap, the current text read fresh from
// disk.
const CANVAS_TEXT_EXTS = new Set([
  '.md', '.markdown', '.txt', '.text', '.json', '.csv', '.tsv', '.log',
  '.xml', '.yaml', '.yml', '.html', '.htm', '.css', '.js', '.ts', '.jsx',
  '.tsx', '.py', '.rb', '.go', '.rs', '.java', '.c', '.h', '.cpp', '.sh',
  '.sql', '.toml', '.ini', '.env', '.svg',
]);
const CANVAS_TEXT_MAX_BYTES = 512 * 1024; // 512 KB, larger files render via iframe

uploadRouter.get('/describe/:fileId', async (c) => {
  const fileId = c.req.param('fileId');
  let db;
  try {
    db = (await import('../../db/connection.js')).getDb();
  } catch (err) {
    return routeFailure(c, logger, err, { status: 500, message: 'Database not available' });
  }

  const row = db.prepare('SELECT file_path, filename, mime_type FROM shared_files WHERE id = ?').get(fileId) as {
    file_path: string; filename: string; mime_type: string;
  } | undefined;
  if (!row) return c.json({ ok: false, error: 'File not found' }, 404);
  if (!fs.existsSync(row.file_path)) {
    return c.json({ ok: false, error: 'File no longer exists on disk' }, 404);
  }

  const ext = path.extname(row.filename).toLowerCase();
  const stat = await fs.promises.stat(row.file_path);
  const isText = CANVAS_TEXT_EXTS.has(ext) || row.mime_type.startsWith('text/');
  let text: string | undefined;
  if (isText && stat.size <= CANVAS_TEXT_MAX_BYTES && canvasMayRead(row.file_path)) {
    try {
      text = await fs.promises.readFile(row.file_path, 'utf-8');
    } catch { /* leave undefined, frontend falls back to the inline URL */ }
  }

  return c.json({
    ok: true,
    data: {
      fileId,
      filename: row.filename,
      mime: row.mime_type,
      ext,
      size: stat.size,
      path: row.file_path,
      text,
      // Relative URLs: the dashboard resolves them against its own origin. The file's time of change is
      // part of them, so a changed file is a new address and never the browser's kept copy.
      inlineUrl: `/api/upload/download/${fileId}?inline=1&v=${stat.mtimeMs}`,
      downloadUrl: `/api/upload/download/${fileId}?v=${stat.mtimeMs}`,
      // Word/Excel render to HTML via /render; null for everything else.
      renderUrl: isOfficeRenderable(ext) ? `/api/upload/render/${fileId}` : null,
    },
  });
});

export { uploadRouter };
