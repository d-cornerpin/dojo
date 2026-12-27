// Files, the scratchpad and the two exec doors (`exec`: argv, no shell;
// `shell`: an audited /bin/zsh script behind its own grant), plus file and
// scratchpad keys. Four things here are load bearing:
// 1. `executeFilePatch` stays EXPORTED, `agent/__tests__/file-patch.test.ts`
//    imports it from HERE.
// 2. The destructive-question authority is ONE function in
//    `brokers/exec-seam.ts`, NOT here.
// 3. `file_write(content:"")` writes an empty file; nothing here re-validates.
// 4. `syncCanvasAfterWrite` lives in `agent/tools/util.ts`; the writes in this
//    module call it.

import * as effectFs from '../../effects/fs.js';
import { keptVersionLine } from '../../effects/kept-versions.js';
import { noteSeen, changedSinceSeen } from '../../read-record.js';
import { NOTHING_RAN } from '../../engine-lines.js';
import { isPrimaryAgent } from '../../../config/platform.js';
import path from 'node:path';
import { isUtf8 } from 'node:buffer';
import { getDb } from '../../../db/connection.js';
import { numberArg } from '../pagination.js';
import { TOOL_PAGE_CHARS, charBoundary } from '../../../memory/tool-result-view.js';
import { readPdfText } from '../../pdf-tools.js';
import type { ToolCall } from '@dojo/shared';
import { imagePixelDimensions } from '../../../memory/budget.js';
import { queueLinkArtifact } from '../../pending-attachments.js';
import { resolvePath } from '../../path-guards.js';
import { resolveArgvArg, resolvePathArg } from '../../brokers/resolve.js';
import { authorizeFs } from '../../brokers/fs.js';
import { grantFor } from '../../brokers/grants.js';
import { listInside, statOf } from '../../path-resolve.js';
import { editDistance } from '../../../tools/name-help.js';
import { runProcess, resolveProcessCwd, processTimeout, type ProcessAudit } from '../process-run.js';
import { personFirstFor } from '../person-first.js';
import { auditLog, syncCanvasAfterWrite, toolsLogger as logger } from '../util.js';
import { TECHNIQUE_FRESH_SENTINEL } from '@dojo/shared';
import type { ToolHandlerMap } from '../handler.js';
import { outsideSpan } from '../../../tools/external-content.js';
import { askText, skipNote } from '../../ask-text.js';

function processAuditFor(agentId: string): ProcessAudit {
  return (target, result, detail) => auditLog(agentId, 'exec', target, result, detail);
}

const waited = new WeakSet<ToolCall>();

/** A call whose caller reads the command's own output, so no person's message hands it back. Kept off the model's arguments. */
export function waitsForItsCommand(call: ToolCall): ToolCall {
  waited.add(call);
  return call;
}

const wakeOnFor = (args: Record<string, unknown>): string | undefined => (typeof args.wake_on === 'string' ? args.wake_on.trim() : '') || undefined;

/**
 * `exec({argv})`: ONE program, literal args, NO shell; authority was already
 * answered at the door (gates.ts, authorizeArgv), this just runs it.
 */
async function executeArgv(agentId: string, args: Record<string, unknown>, asWritten: Record<string, unknown>): Promise<string> {
  const resolved = resolveArgvArg(args.argv);
  if (!resolved.ok) {
    return `Error: ${resolved.reason}. exec takes an argv ARRAY: exec({argv:["ls","-la","/tmp"]}). For pipes, redirection, globbing or loops use the shell tool instead: shell({script:"..."}).`;
  }
  const { cwd, error } = resolveProcessCwd(args.cwd);
  if (error) return error;
  const timeout = processTimeout(args.timeout, agentId);
  logger.info('Executing program', { argv: resolved.value.argv, timeout, cwd }, agentId);
  const written = resolveArgvArg(asWritten.argv);
  return runProcess({
    auditTarget: resolved.value.display,
    file: resolved.value.program,
    argv: [...resolved.value.argv.slice(1)],
    timeout, cwd,
    audit: processAuditFor(agentId),
    // Person-first wake label: the call as written, never a saved login's value.
    personFirst: personFirstFor(agentId, written.ok ? written.value.display : 'a command'),
    background: args.background === true,
    wakeOn: wakeOnFor(args),
  });
}

/**
 * `shell({script})`: `/bin/zsh -c <script>`, the pipe/loop/redirect door.
 * Semantics match `execFile('/bin/zsh', ['-c', script])` byte for byte; the
 * script arrives as one named argument and the audit row carries it all.
 */
async function executeShellScript(agentId: string, args: Record<string, unknown>, asWritten: Record<string, unknown>, handsBack: boolean, env?: Record<string, string>): Promise<string> {
  const script = typeof args.script === 'string' ? args.script : '';
  if (script.trim().length === 0) {
    return 'Error: shell requires a non-empty `script` string, e.g. shell({script:"ls -la | wc -l"}).';
  }
  const { cwd, error } = resolveProcessCwd(args.cwd);
  if (error) return error;
  const timeout = processTimeout(args.timeout, agentId);
  // Audit the FULL script text, not a base command; the own door is for this.
  logger.info('Executing shell script', { script, timeout, cwd }, agentId);
  return runProcess({
    auditTarget: script,
    file: '/bin/zsh',
    argv: ['-c', script],
    timeout, cwd,
    audit: processAuditFor(agentId),
    // Person-first wake label: the call as written, never a saved login's value.
    ...(handsBack ? { personFirst: personFirstFor(agentId, `shell script "${typeof asWritten.script === 'string' ? asWritten.script : ''}"`) } : {}),
    background: args.background === true,
    wakeOn: wakeOnFor(args),
    ...(env ? { env } : {}),
  });
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const IMAGE_MEDIA_TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp',
};
// Max file size for vision injection (20MB)
const MAX_VISION_FILE_SIZE = 20 * 1024 * 1024;

// A persisted attachment row (messages.attachments JSON array), see
// db/migrations/011_attachments.sql. All fields optional: model/route-fed.
interface StoredAttachment {
  fileId?: string;
  filename?: string;
  mimeType?: string;
  size?: number;
  path?: string;
}

// Assist for a model-floor miss: with an image attached the model sometimes
// calls file_read on a FABRICATED path, the original name WITHOUT the stored
// timestamp prefix (uploads are <timestamp>_<sanitized>, upload.ts). On a
// name match return the exact stored path already disclosed to the model,
// never content; a corrected retry still runs every permission check.
function findAttachmentByName(agentId: string, requested: string): StoredAttachment | null {
  const wantBase = path.basename(requested).toLowerCase();
  // Mirror the upload sanitizer (`storeUnder`, gateway/upload-store.ts).
  const sanitize = (s: string): string => s.replace(/[^a-zA-Z0-9._-]/g, '_');
  const wantSanitized = sanitize(path.basename(requested)).toLowerCase();

  let rows: Array<{ attachments: string | null }>;
  try {
    rows = getDb().prepare(
      `SELECT attachments FROM messages
       WHERE agent_id = ? AND attachments IS NOT NULL AND attachments != '[]'
       ORDER BY rowid DESC LIMIT 30`,
    ).all(agentId) as Array<{ attachments: string | null }>;
  } catch {
    return null;
  }

  for (const row of rows) {
    if (!row.attachments) continue;
    let list: unknown;
    try {
      list = JSON.parse(row.attachments);
    } catch {
      continue; // skip unparseable rows
    }
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const att = item as StoredAttachment;
      if (typeof att.path !== 'string' || att.path === '') continue;
      const attName = typeof att.filename === 'string' ? att.filename : '';
      const attPathBase = path.basename(att.path);
      const attNameLower = attName.toLowerCase();
      const attPathBaseLower = attPathBase.toLowerCase();
      const matches =
        (attNameLower !== '' && attNameLower === wantBase) ||
        (attPathBaseLower === wantBase) ||
        (attNameLower !== '' && sanitize(attName).toLowerCase() === wantSanitized) ||
        (attPathBaseLower === wantSanitized);
      if (matches) return att;
    }
  }
  return null;
}

// Tail for a file_read miss: the already-disclosed stored path plus the
// timestamp-prefix reminder; images already arrive via vision or caption.
function attachmentPathHint(att: StoredAttachment): string {
  return ` A recent attachment matches this name. Its stored path is: ${att.path}. Attachments are stored with a timestamp prefix; use the exact Path from the attachment pointer. Note: image attachments are already provided to you via vision or caption; re-reading the image file is usually unnecessary.`;
}

// Null only when nothing is there; any other failure to look throws and is reported as itself.
const statIfThere = (target: string) => effectFs.promises.stat(target).catch((err: NodeJS.ErrnoException) => {
  if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
  throw err;
});

// The names nearest a missing one, from a folder this agent may list (the question file_list is asked); else ''.
function closestNamesNote(agentId: string, missing: string): string {
  const dir = path.dirname(missing);
  const folder = resolvePathArg(dir);
  if (!folder.ok || !authorizeFs(grantFor(agentId), 'fs_read', folder.value, 'list').allowed) return '';
  const wanted = path.basename(missing).toLowerCase();
  const stem = path.parse(missing).name.toLowerCase();
  const near = listInside(dir).slice(0, 5000)
    .map((full) => { const name = path.basename(full).toLowerCase(); return { full, other: name.includes(stem) ? 0 : 1, far: editDistance(wanted, name) }; })
    .sort((a, b) => a.other - b.other || a.far - b.far)
    .slice(0, 5)
    .map((e) => JSON.stringify(path.basename(e.full) + (statOf(e.full)?.isDirectory() ? '/' : '')));
  return near.length ? ` Closest names in ${dir}: ${near.join(', ')}.` : '';
}

async function executeFileRead(
  agentId: string,
  args: Record<string, unknown>,
): Promise<string | { text: string; contentBlocks: Array<{ type: string; [key: string]: unknown }> }> {
  const filePath = resolvePath(args.path as string);

  if (!path.isAbsolute(filePath)) {
    // A non-absolute path is the shape of the fabricated-filename miss, so
    // try the attachment assist before the plain refusal.
    const att = findAttachmentByName(agentId, filePath);
    if (att) {
      auditLog(agentId, 'file_read', filePath, 'error', 'Path must be absolute; attachment-name hint returned');
      return `Error: Path must be absolute. Use ~ for home directory or provide a full path.${attachmentPathHint(att)}`;
    }
    auditLog(agentId, 'file_read', filePath, 'error', 'Path must be absolute (use ~ for home directory)');
    return 'Error: Path must be absolute. Use ~ for home directory or provide a full path.';
  }

  try {
    const stat = await statIfThere(filePath);
    if (!stat) {
      // Assist: the model may have dropped the timestamp prefix off an
      // attachment name; the sensitive-path block ran and a retry re-checks.
      const att = findAttachmentByName(agentId, filePath);
      if (att) {
        auditLog(agentId, 'file_read', filePath, 'error', 'File not found; attachment-name hint returned');
        return `Error: File not found: ${filePath}.${attachmentPathHint(att)}`;
      }
      auditLog(agentId, 'file_read', filePath, 'error', 'File not found');
      return `Error: File not found: ${filePath}.${closestNamesNote(agentId, filePath)}`;
    }

    if (stat.isDirectory()) {
      auditLog(agentId, 'file_read', filePath, 'error', 'Path is a directory');
      return 'Error: Path is a directory, use file_list instead';
    }

    const ext = path.extname(filePath).toLowerCase();

    // Image files: return as a vision content block, as with chat attachments.
    if (IMAGE_EXTENSIONS.has(ext)) {
      if (stat.size > MAX_VISION_FILE_SIZE) {
        auditLog(agentId, 'file_read', filePath, 'error', `Image too large: ${stat.size} bytes`);
        return `Error: Image is too large (${(stat.size / 1024 / 1024).toFixed(1)}MB). Max is 20MB.`;
      }
      const data = await effectFs.promises.readFile(filePath);
      const mediaType = IMAGE_MEDIA_TYPES[ext] ?? 'image/png';
      // Kept by reference, not by bytes: the row stores the path and sizes, never the base64.
      const dims = imagePixelDimensions(data);
      const source: Record<string, unknown> = { type: 'path', path: filePath, media_type: mediaType, bytes: stat.size };
      if (dims) { source.width = dims.width; source.height = dims.height; }

      auditLog(agentId, 'file_read', filePath, 'success', `image ${stat.size} bytes`);
      noteSeen(agentId, filePath, stat.mtimeMs);

      return {
        text: `Image loaded: ${filePath} (${(stat.size / 1024).toFixed(0)}KB, ${mediaType})`,
        contentBlocks: [
          { type: 'text', text: `Image: ${path.basename(filePath)} (${(stat.size / 1024).toFixed(0)}KB)` },
          { type: 'image', source },
        ],
      };
    }

    // A PDF is read as its text, by the reader `pdf_read` uses.
    if (ext === '.pdf') {
      const text = await readPdfText(filePath);
      const failed = text.startsWith('Error');
      auditLog(agentId, 'file_read', filePath, failed ? 'error' : 'success', `pdf ${stat.size} bytes`);
      if (!failed) noteSeen(agentId, filePath, stat.mtimeMs);
      return text;
    }

    // ── Text files: return as text ──
    const content = await effectFs.promises.readFile(filePath, 'utf-8');
    // With a question, a small model answers from the whole file; when it cannot, the page comes back as usual.
    let skippedNote = '';
    if (typeof args.question === 'string' && args.question.trim() !== '') {
      const asked = await askText(agentId, args.question.trim(), content, `File: ${filePath}`);
      if ('answer' in asked) {
        auditLog(agentId, 'file_read', filePath, 'success', 'question answered');
        noteSeen(agentId, filePath, stat.mtimeMs);
        return `Answer from a small model that read ${filePath}${asked.readNote}:\n\n${asked.answer}`;
      }
      skippedNote = `${skipNote('question', asked.skipped)}\n\n`;
    }
    const allLines = content.split('\n');
    const totalLines = allLines.length;

    // Pagination returns exactly the requested range with line numbers.
    const offsetNum = numberArg(args.offset);
    const limitNum = numberArg(args.limit);
    const offset = offsetNum !== null ? Math.max(0, Math.floor(offsetNum)) : null;
    const limit = limitNum !== null ? Math.max(1, Math.floor(limitNum)) : null;

    if (offset !== null && offset >= totalLines) {
      auditLog(agentId, 'file_read', filePath, 'success', `offset ${offset} past the end (${totalLines} lines)`);
      return `${skippedNote}[${filePath} has ${totalLines} lines; offset ${offset} is past its end.]`;
    }
    {
      const startLine = offset ?? 0;
      const requestedCount = limit ?? 5000;
      const endLine = Math.min(startLine + requestedCount, totalLines);

      // One page (`memory/tool-result-view.ts`), gutters, note and footer included, so the whole of it
      // and the "continue at offset N" footer at its end are seen.
      // Per-line cap: one huge line (e.g. embedded base64) must not blow the
      // model context through `slice.length > 0`, which always admits row one.
      // `column` reads on inside the first line, a page at a time.
      const MAX_LINE_CHARS = 4_000;
      const columnNum = numberArg(args.column);
      const column = columnNum !== null ? Math.max(0, Math.floor(columnNum)) : null;
      const firstLength = allLines[startLine]?.length ?? 0;
      if (column !== null && column > 0 && column >= firstLength) {
        auditLog(agentId, 'file_read', filePath, 'success', `column ${column} past the end (${firstLength} chars)`);
        return `${skippedNote}[Line ${startLine + 1} of ${filePath} has ${firstLength} chars; column ${column} is past its end.]`;
      }
      const cutMark = (length: number): string => ` … [line cut: ${length} chars in all]`;
      // Written after the file's own text, so that it stays outside the fence of a received file.
      const readOn = (i: number, at: number): string =>
        `\n[Line ${i + 1} is cut. The rest of it: file_read(path="${filePath}", offset=${i}, column=${at})]`;
      const lineWidth = String(endLine).length;   // gutter width: the widest line number this page can hold
      // Footer worst-cased up front (page may end at the last line) and reserved from budget.
      // Footer line numbers are the gutter's (1-based inclusive); offset stays lines-to-skip.
      const footerFor = (end: number): string => {
        const remaining = totalLines - end;
        return `\n\n[Read lines ${startLine + 1}-${end} of ${totalLines} total. ${remaining} more lines remain.\n` +
          ` To continue: file_read(path="${filePath}", offset=${end}, limit=${Math.min(remaining, 5000)}).]`;
      };
      const budget = TOOL_PAGE_CHARS - footerFor(totalLines).length - skippedNote.length;
      const slice: string[] = [];
      let chars = 0;
      let actualEnd = startLine;
      let midLine = false;
      let readOns = '';
      for (let i = startLine; i < endLine && !midLine; i++) {
        const line = allLines[i] ?? '';
        const gutter = `${String(i + 1).padStart(lineWidth)}\t`;
        const inside = i === startLine && column !== null;
        const from = inside ? charBoundary(line, column, 'back') : 0;
        const room = inside
          ? budget - gutter.length - 1 - cutMark(line.length).length - readOn(i, line.length).length
          : MAX_LINE_CHARS;
        const to = charBoundary(line, Math.min(line.length, from + room), 'back');
        const cut = to < line.length;
        const row = gutter + line.slice(from, to) + (cut ? cutMark(line.length) : '');
        const after = cut ? readOn(i, to) : '';
        if (chars + row.length + 1 + after.length > budget && slice.length > 0) break;
        slice.push(row);
        readOns += after;
        chars += row.length + 1 + after.length;
        actualEnd = i + 1;
        midLine = inside && cut;   // the next page is the rest of this line, not the line after it
      }

      // The file's lines; the calls and footers after them are the platform's.
      let result = skippedNote + outsideSpan(slice.join('\n')) + readOns;
      if (!midLine && actualEnd < totalLines) {
        result += footerFor(actualEnd);
      } else if (!midLine && startLine > 0) {
        result += `\n\n[End of file. Read lines ${startLine + 1}-${actualEnd} of ${totalLines} total.]`;
      }

      auditLog(agentId, 'file_read', filePath, 'success', `${stat.size} bytes (lines ${startLine}-${actualEnd}/${totalLines})`);
      noteSeen(agentId, filePath, stat.mtimeMs);
      return result;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    auditLog(agentId, 'file_read', filePath, 'error', msg);
    return `Error reading file: ${msg}`;
  }
}

// Corrective guidance for file_write/file_append aimed at a DIRECTORY, an error since
// nothing was saved; used by both the up-front check and the catch, no raw EISDIR.
function directoryTargetGuidance(tool: 'file_write' | 'file_append', dirPath: string): string {
  const base = dirPath.replace(/[/\\]+$/, '');
  const example = path.join(base, 'brief.md');
  return (
    `Error: that path is a directory, not a file, so nothing was written. ` +
    `Pass a full file path that includes a filename and extension, for example: ${example} ` +
    `(pick a name and extension that fit what you are saving), then call ${tool} again with that path.`
  );
}

/** Local 24-hour wall time of a moment, as HH:MM. */
function hhmm(at: Date): string {
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

/** The canvas sentence on a write answer: opened, held back with its page problems, or nothing. */
function canvasNote(canvas: { opened: boolean; problems?: string[];warning?:string }): string {
  if(canvas.warning)return '\n'+(canvas.opened?'Canvas opened. ':'')+canvas.warning;
  if (canvas.opened) return '\nThis document is now open in the canvas, the user can see it. No need to call canvas_render; just tell them what you did.';
  if (canvas.problems?.length) return `\nThe page was written but not shown: it has these errors: ${canvas.problems.join('; ')}. Fix them and write it again; it opens by itself once it loads cleanly.`;
  return '';
}

async function executeFileWrite(agentId: string, args: Record<string, unknown>): Promise<string> {
  const filePath = resolvePath(args.path as string);
  const content = args.content as string;

  if (!path.isAbsolute(filePath)) {
    auditLog(agentId, 'file_write', filePath, 'error', 'Path must be absolute (use ~ for home directory)');
    return 'Error: Path must be absolute. Use ~ for home directory or provide a full path.';
  }

  // Directory target: an existing directory, or trailing-separator intent
  // before the folder exists. Never let EISDIR throw.
  const trailingSep = /[/\\]\s*$/.test(String(args.path ?? '')) || /[/\\]$/.test(filePath);
  let existing: Awaited<ReturnType<typeof effectFs.promises.stat>> | null = null;
  try { existing = await effectFs.promises.stat(filePath); } catch { /* not present yet */ }
  if (existing?.isDirectory() || trailingSep) {
    auditLog(agentId, 'file_write', filePath, 'error', 'target is a directory, not a file (no filename supplied)');
    return directoryTargetGuidance('file_write', filePath);
  }

  // The file moved after this agent last saw it: a helper is refused, the main agent
  // writes as asked and is told after the write (RULE TWO: never a block on the main agent).
  const changedAt = existing ? changedSinceSeen(agentId, filePath, existing.mtimeMs) : null;
  if (changedAt && !isPrimaryAgent(agentId)) {
    auditLog(agentId, 'file_write', filePath, 'error', 'changed since last read');
    return `${NOTHING_RAN} ${filePath} changed at ${hhmm(changedAt)} after you last read it, so it was not overwritten. Read it again with file_read, then write.`;
  }

  try {
    const dir = path.dirname(filePath);
    await effectFs.promises.mkdir(dir, { recursive: true });
    await effectFs.promises.writeFile(filePath, content, 'utf-8');
    auditLog(agentId, 'file_write', filePath, 'success', `${content.length} bytes written`);
    noteSeen(agentId, filePath);

    // The finalize backstop links the file only if the reply leaves the dashboard.
    queueLinkArtifact(agentId, filePath, { size: Buffer.byteLength(content, 'utf-8') });
    // Auto-open documents (html/markdown/text) in the canvas; refresh if already shown. A page
    // with script errors or a blank body is not opened: its problems are the last thing the agent reads.
    const canvas = await syncCanvasAfterWrite(agentId, filePath);
    const changedNote = changedAt ? `\nThis file had changed at ${hhmm(changedAt)} after you last read it.` : '';
    return `File written successfully: ${filePath} (${content.length} bytes)${changedNote}${keptVersionLine(filePath)}${canvasNote(canvas)}`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    auditLog(agentId, 'file_write', filePath, 'error', msg);
    // A slipped EISDIR becomes the same guidance.
    if ((err as NodeJS.ErrnoException)?.code === 'EISDIR') {
      return directoryTargetGuidance('file_write', filePath);
    }
    return `Error writing file: ${msg}`;
  }
}

async function executeFileAppend(agentId: string, args: Record<string, unknown>): Promise<string> {
  const filePath = resolvePath(args.path as string);
  const content = (args.content as string) ?? '';
  const ensureNewline = args.ensure_newline !== false; // default true

  if (!path.isAbsolute(filePath)) {
    auditLog(agentId, 'file_write', filePath, 'error', 'Path must be absolute (use ~ for home directory)');
    return 'Error: Path must be absolute. Use ~ for home directory or provide a full path.';
  }

  // Same directory-target guard as file_write: guidance, not a raw EISDIR.
  const trailingSep = /[/\\]\s*$/.test(String(args.path ?? '')) || /[/\\]$/.test(filePath);
  let existingDir = false;
  try { existingDir = (await effectFs.promises.stat(filePath)).isDirectory(); } catch { /* not present yet */ }
  if (existingDir || trailingSep) {
    auditLog(agentId, 'file_write', filePath, 'error', 'target is a directory, not a file (no filename supplied)');
    return directoryTargetGuidance('file_append', filePath);
  }

  try {
    const dir = path.dirname(filePath);
    await effectFs.promises.mkdir(dir, { recursive: true });

    let leading = '';
    if (ensureNewline) {
      // Peek the trailing byte (stat + 1-byte read on the write handle) to decide
      // whether a separator newline is needed; its content never leaves this function.
      let existingSize = 0;
      try {
        const stat = await effectFs.promises.stat(filePath);
        existingSize = stat.size;
      } catch { /* file doesn't exist, append creates it, no leading newline needed */ }
      if (existingSize > 0) {
        const fh = await effectFs.promises.open(filePath, 'r+');
        try {
          const buf = Buffer.alloc(1);
          await fh.read(buf, 0, 1, existingSize - 1);
          if (buf[0] !== 0x0a) leading = '\n'; // not LF, add one
        } finally {
          await fh.close();
        }
      }
    }

    const payload = leading + content;
    // Nothing waits from this check to the append. A file that moved since this agent saw it stays unseen.
    let unseen = false;
    try { unseen = changedSinceSeen(agentId, filePath, effectFs.statSync(filePath).mtimeMs) !== null; } catch { /* a new file */ }
    effectFs.writeFileSync(filePath, payload, { encoding: 'utf-8', flag: 'a' });
    if (!unseen) noteSeen(agentId, filePath);
    const stat = await effectFs.promises.stat(filePath);
    auditLog(agentId, 'file_write', filePath, 'success', `${payload.length} bytes appended (total ${stat.size})`);

    queueLinkArtifact(agentId, filePath, { size: stat.size });
    // The canvas refreshes or auto-opens after this write too, exactly as after `file_write`:
    // the outcome must not hinge on which write tool the model picked.
    const canvas = await syncCanvasAfterWrite(agentId, filePath);
    return `Appended ${payload.length} bytes to ${filePath}. Total size: ${stat.size} bytes.${canvasNote(canvas)}`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    auditLog(agentId, 'file_write', filePath, 'error', msg);
    if ((err as NodeJS.ErrnoException)?.code === 'EISDIR') {
      return directoryTargetGuidance('file_append', filePath);
    }
    return `Error appending to file: ${msg}`;
  }
}

// file_patch: the in-place edit is atomic and all or nothing: no write when any search
// string is missing; temp+rename, text only, sensitive paths blocked as in file_read.

interface FilePatch {
  search: string;
  replace: string;
  replace_all?: boolean;
}

export async function executeFilePatch(
  agentId: string,
  args: Record<string, unknown>,
): Promise<string> {
  const filePath = resolvePath(args.path as string);
  const patches = args.patches as FilePatch[];
  const dryRun = args.dry_run === true;

  if (!path.isAbsolute(filePath)) {
    auditLog(agentId, 'file_patch', filePath, 'error', 'Path must be absolute');
    return 'Error: Path must be absolute. Use ~ for home directory or provide a full path.';
  }

  // Validate every patch up front so we fail fast before reading the file.
  for (let i = 0; i < patches.length; i++) {
    const p = patches[i];
    if (!p || typeof p !== 'object') {
      return `Error: patches[${i}] must be an object with { search, replace }.`;
    }
    if (typeof p.search !== 'string' || p.search.length === 0) {
      return `Error: patches[${i}].search must be a non-empty string. An empty search would match everywhere.`;
    }
    if (typeof p.replace !== 'string') {
      return `Error: patches[${i}].replace must be a string (use "" to delete the matched span).`;
    }
  }

  let stat: import('node:fs').Stats | null;
  try {
    stat = await statIfThere(filePath);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    auditLog(agentId, 'file_patch', filePath, 'error', msg);
    return `Error reading file: ${msg}`;
  }
  if (!stat) {
    auditLog(agentId, 'file_patch', filePath, 'error', 'File not found');
    return `Error: File not found: ${filePath}. file_patch only edits files that already exist, use file_write to create new ones.${closestNamesNote(agentId, filePath)}`;
  }
  if (stat.isDirectory()) {
    return `Error: ${filePath} is a directory, not a file.`;
  }

  // From this read to the rename nothing waits, so another agent's patch cannot land in between.
  let original: string;
  try {
    const buf = effectFs.readFileSync(filePath);
    // Binary detection: NUL bytes mark it; only the first 8KB is sampled so
    // a 20MB file isn't scanned per patch call.
    const sample = buf.subarray(0, Math.min(8192, buf.length));
    if (sample.includes(0)) {
      auditLog(agentId, 'file_patch', filePath, 'error', 'binary file');
      return `Error: ${filePath} appears to be binary (contains null bytes). file_patch only operates on text files.`;
    }
    if (!isUtf8(buf)) {
      auditLog(agentId, 'file_patch', filePath, 'error', 'not UTF-8');
      return `Error: ${filePath} is not UTF-8 text, and writing it back would damage its other characters, so nothing was changed. Convert it to UTF-8 first (for example iconv -f WINDOWS-1252 -t UTF-8), then patch.`;
    }
    original = buf.toString('utf-8');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    auditLog(agentId, 'file_patch', filePath, 'error', `read failed: ${msg}`);
    return `Error reading file: ${msg}`;
  }

  // Apply patches in sequence, tracking counts; if ANY search is missing,
  // abort, never a silent zero-replacement success.
  let working = original;
  const counts: number[] = [];
  for (let i = 0; i < patches.length; i++) {
    const p = patches[i];
    if (!working.includes(p.search)) {
      const preview = p.search.length > 120 ? p.search.slice(0, 120) + '…' : p.search;
      auditLog(agentId, 'file_patch', filePath, 'error', `patch ${i + 1} not found`);
      return (
        `Error: patch ${i + 1} of ${patches.length} did not match. Search string was not found in the file:\n` +
        `  search: ${JSON.stringify(preview)}\n` +
        `No changes have been written. Read the file again to confirm the exact text, whitespace, line endings, and case all matter.`
      );
    }
    if (p.replace_all) {
      // split/join: replaces every occurrence and gives a stable count with
      // no regex-escaping pitfalls.
      const parts = working.split(p.search);
      counts.push(parts.length - 1);
      working = parts.join(p.replace);
    } else {
      const idx = working.indexOf(p.search);
      working = working.slice(0, idx) + p.replace + working.slice(idx + p.search.length);
      counts.push(1);
    }
  }

  const summary = patches
    .map((p, i) => {
      const tag = p.replace_all ? 'replace_all' : 'replace';
      const sPreview = p.search.length > 60 ? p.search.slice(0, 60) + '…' : p.search;
      return `  patch ${i + 1}: ${counts[i]} replacement${counts[i] === 1 ? '' : 's'} (${tag}, search=${JSON.stringify(sPreview)})`;
    })
    .join('\n');

  if (dryRun) {
    const beforeBytes = Buffer.byteLength(original, 'utf-8');
    const afterBytes = Buffer.byteLength(working, 'utf-8');
    auditLog(agentId, 'file_patch_dry_run', filePath, 'success', `dry_run: ${counts.reduce((a, b) => a + b, 0)} total replacements`);
    return (
      `[Dry run, no changes written.]\n` +
      `${filePath} (${beforeBytes} → ${afterBytes} bytes)\n${summary}`
    );
  }

  // A file that moved since this agent saw it stays unseen: the patch showed it none of the other change.
  const unseen = changedSinceSeen(agentId, filePath, stat.mtimeMs) !== null;

  // Atomic write (temp sibling, then rename) lives WHOLE in `effects/fs.ts`,
  // same rename and best-effort cleanup, the error rethrown unchanged. The
  // tmp sibling is not a resource this tool NAMES: declaring it would
  // describe the mechanism, not the effect.
  try {
    effectFs.atomicWriteFileSync(filePath, working, 'utf-8');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    auditLog(agentId, 'file_patch', filePath, 'error', `write failed: ${msg}`);
    return `Error writing patched file: ${msg}`;
  }

  const beforeBytes = Buffer.byteLength(original, 'utf-8');
  const afterBytes = Buffer.byteLength(working, 'utf-8');
  const totalReplacements = counts.reduce((a, b) => a + b, 0);
  auditLog(agentId, 'file_patch', filePath, 'success', `${totalReplacements} replacements across ${patches.length} patches`);
  if (!unseen) noteSeen(agentId, filePath);
  // The canvas refreshes or auto-opens after this write too, as after `file_append`.
  const patchCanvas = await syncCanvasAfterWrite(agentId, filePath);
  return (
    `Patched ${filePath} (${beforeBytes} → ${afterBytes} bytes, ${totalReplacements} total replacements)\n${summary}${keptVersionLine(filePath)}${canvasNote(patchCanvas)}`
  );
}

async function executeFileList(agentId: string, args: Record<string, unknown>): Promise<string> {
  const dirPath = resolvePath(args.path as string);

  if (!path.isAbsolute(dirPath)) {
    auditLog(agentId, 'file_read', dirPath, 'error', 'Path must be absolute (use ~ for home directory)');
    return 'Error: Path must be absolute. Use ~ for home directory or provide a full path.';
  }

  try {
    const stat = await statIfThere(dirPath);
    if (!stat) {
      auditLog(agentId, 'file_read', dirPath, 'error', 'Directory not found');
      return `Error: Directory not found: ${dirPath}.${closestNamesNote(agentId, dirPath)}`;
    }

    if (!stat.isDirectory()) {
      auditLog(agentId, 'file_read', dirPath, 'error', 'Path is not a directory');
      return 'Error: Path is not a directory, use file_read instead';
    }

    const entries = await effectFs.promises.readdir(dirPath, { withFileTypes: true });
    const lines = await Promise.all(entries.map(async entry => {
      const type = entry.isDirectory() ? 'dir' : entry.isSymbolicLink() ? 'link' : 'file';
      try {
        const entryPath = path.join(dirPath, entry.name);
        const entryStat = await effectFs.promises.stat(entryPath);
        const size = entry.isDirectory() ? '-' : formatBytes(entryStat.size);
        return `${type}\t${size}\t${entry.name}`;
      } catch {
        return `${type}\t-\t${entry.name}`;
      }
    }));

    auditLog(agentId, 'file_read', dirPath, 'success', `${entries.length} entries`);
    return `Directory: ${dirPath}\n\n` + lines.join('\n');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    auditLog(agentId, 'file_read', dirPath, 'error', msg);
    return `Error listing directory: ${msg}`;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)}G`;
}



export const fsHandlers: ToolHandlerMap = {
  async "exec"({ agentId, args, toolCall }) {
    let content = '';
    let isError = false;
    content = await executeArgv(agentId, args, toolCall?.arguments ?? args);
    isError = content.startsWith('Error');
    return { content, isError };
  },

  async "shell"({ agentId, args, toolCall, env }) {
    let content = '';
    let isError = false;
    content = await executeShellScript(agentId, args, toolCall?.arguments ?? args, !waited.has(toolCall), env);
    isError = content.startsWith('Error');
    return { content, isError };
  },

  async "file_read"({ agentId, args, toolCall }) {
    let content = '';
    let isError = false;
    const fileResult = await executeFileRead(agentId, args);
    if (typeof fileResult === 'string') {
      content = fileResult;
      isError = content.startsWith('Error');
    } else {
      content = fileResult.text;
      // The runtime reads __contentBlocks to build the model's tool_result.
      (toolCall as unknown as Record<string, unknown>).__contentBlocks = fileResult.contentBlocks;
    }
    return { content, isError };
  },

  async "file_write"({ agentId, args }) {
    let content = '';
    let isError = false;
    content = await executeFileWrite(agentId, args);
    isError = content.startsWith('Error') || content.startsWith(NOTHING_RAN);
    return { content, isError };
  },

  async "file_append"({ agentId, args }) {
    let content = '';
    let isError = false;
    content = await executeFileAppend(agentId, args);
    isError = content.startsWith('Error');
    return { content, isError };
  },

  async "scratchpad_set"({ agentId, args }) {
    let content = '';
    let isError = false;
    const SCRATCHPAD_MAX_CHARS = 8000;
    const newContent = args.content as string;
    if (newContent.length > SCRATCHPAD_MAX_CHARS) {
      content = `Error: scratchpad content is ${newContent.length} chars; cap is ${SCRATCHPAD_MAX_CHARS}. Move detail into a real file and keep the scratchpad as a high-level index.`;
      isError = true;
      return { content, isError };
    }
    // Refuse to stash technique bodies: the scratchpad is re-injected every
    // turn, reintroducing the staleness the freshness enforcement prevents.
    // Storing WHAT THEY DECIDED (parameters, paths, errors hit) is fine.
    if (newContent.includes(TECHNIQUE_FRESH_SENTINEL)) {   // the fresh-read banner string, from @dojo/shared
      content =
        'Refused: scratchpad content contains a technique fresh-read banner, looks like a copy-paste of technique_read / use_technique output. Scratchpad is re-injected on every turn, which would re-introduce the staleness the engine prevents on the tool-result side. Vault decisions ("chose path X for reason Y") or step-state ("step 3: writing yaml") in the scratchpad, re-call technique_read whenever you need the actual technique body.';
      isError = true;
      return { content, isError };
    }
    try {
      const scratchDb = getDb();
      const row = scratchDb.prepare('SELECT config FROM agents WHERE id = ?').get(agentId) as { config: string } | undefined;
      const cfg = row?.config ? JSON.parse(row.config) as Record<string, unknown> : {};
      cfg.scratchpad = newContent;
      scratchDb.prepare("UPDATE agents SET config = ? WHERE id = ?").run(JSON.stringify(cfg), agentId);
      content = `Scratchpad updated (${newContent.length} chars). It will be re-injected at the top of your context on every turn until you clear it or your session resets.`;
    } catch (err) {
      content = `Error setting scratchpad: ${err instanceof Error ? err.message : String(err)}`;
      isError = true;
    }
    return { content, isError };
  },

  async "scratchpad_clear"({ agentId }) {
    let content = '';
    let isError = false;
    try {
      const scratchDb = getDb();
      const row = scratchDb.prepare('SELECT config FROM agents WHERE id = ?').get(agentId) as { config: string } | undefined;
      const cfg = row?.config ? JSON.parse(row.config) as Record<string, unknown> : {};
      delete cfg.scratchpad;
      scratchDb.prepare("UPDATE agents SET config = ? WHERE id = ?").run(JSON.stringify(cfg), agentId);
      content = 'Scratchpad cleared.';
    } catch (err) {
      content = `Error clearing scratchpad: ${err instanceof Error ? err.message : String(err)}`;
      isError = true;
    }
    return { content, isError };
  },

  async "file_patch"({ agentId, args }) {
    let content = '';
    let isError = false;
    if (!Array.isArray(args.patches) || args.patches.length === 0) {
      content = 'Error: patches must be a non-empty array of { search, replace } objects.';
      isError = true;
      return { content, isError };
    }
    content = await executeFilePatch(agentId, args);
    isError = content.startsWith('Error');
    return { content, isError };
  },

  async "file_list"({ agentId, args }) {
    let content = '';
    let isError = false;
    content = await executeFileList(agentId, args);
    isError = content.startsWith('Error');
    return { content, isError };
  },
};
