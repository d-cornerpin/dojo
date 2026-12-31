// Helpers shared by the tool handlers: a category module may not import `agent/tools/index.ts`
// (that closes an import cycle), so what several of them need lives here.

import path from 'node:path';
// The fs probes below answer their own `catch` with null / { opened: false }: they run on
// the caller's grant, not as tools. Null means "no file", never "refused".
import * as effectFs from '../effects/fs.js';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../../db/connection.js';
import { createLogger } from '../../logger.js';
import { isDreamerAgent, isHealerAgent } from '../../config/platform.js';
import { outsideBase, getTunnelStatus } from '../../services/tunnel.js';
import { copyForLink } from '../../services/public-share.js';
import { canvasMayRead } from '../../services/canvas-html.js';
import { getCurrentToolCallId } from '../turn-state.js';
import { turnStamp } from '../turn-context.js';
import { answersAContact, fileHandoverWords, userWords, currentAddress, replyChannelWords } from '../v2/turn-address.js';
import { redactText } from '../../inspect/redact.js';
import { broadcast } from '../../gateway/ws.js';
import { queueCanvasDoc, queueLinkArtifact } from '../pending-attachments.js';
import { setCurrentCanvas, getCurrentCanvas } from '../canvas-state.js';

/** Shared toolbox logger: log through this, so every line carries the `tools` label. */
export const toolsLogger = createLogger('tools');

const AUDIT_ACTION_MAP: Record<string, string> = {
  file_read: 'file_read',
  file_list: 'file_read',
  file_write: 'file_write',
  file_patch: 'file_write',
  exec: 'exec',
  shell: 'exec',
};

export function auditActionOf(tool: string): string {
  return AUDIT_ACTION_MAP[tool] ?? 'tool_call';
}

export function auditLog(agentId: string, actionType: string, target: string | null, result: 'success' | 'denied' | 'error', detail?: string, callId?: string | null): void {
  try {
    const db = getDb();
    // Normalize action_type to match the CHECK constraint
    const normalizedAction = auditActionOf(actionType);
    // Audit rows have no TTL and ride the diagnostics export, so a secret is blanked before the row is written.
    const safeTarget = target === null ? null : redactText(target, [agentId]);
    const safeDetail = detail === undefined ? null : redactText(detail, [agentId]);
    // Every audit row carries the turn that ran it, the root it served, and the call id.
    const { turnNumber, root } = turnStamp(agentId);
    db.prepare(`
      INSERT INTO audit_log (id, agent_id, action_type, target, result, detail, turn_number, call_id, root_kind, root_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `).run(uuidv4(), agentId, normalizedAction, safeTarget, result, safeDetail,
      turnNumber, callId ?? getCurrentToolCallId(agentId), root?.kind ?? null, root?.id ?? null);
  } catch (err) {
    toolsLogger.error('Failed to write audit log', {
      error: err instanceof Error ? err.message : String(err),
    }, agentId);
  }
}

function getDownloadUrl(fileId: string): string {
  try {
    const base = outsideBase();
    if (base) return `${base}/api/upload/download/${fileId}`;
  } catch { /* tunnel module may not be loaded yet */ }
  const port = process.env.DOJO_PORT ?? '3001';
  return `http://localhost:${port}/api/upload/download/${fileId}`;
}

export const opensOnlyOnThisMac = (url: string): boolean => /^https?:\/\/localhost[:/]/i.test(url);

/** The "Download:" line that leaves the dashboard. A link only this Mac can open is never sent off it: the line says so instead. */
export const channelLine = (url: string, file: string): string =>
  opensOnlyOnThisMac(url) ? `Download: ${path.basename(file)} opens only on the Mac running the Dojo until its tunnel is on.` : `Download: ${url}`;

// A download or share link only this Mac can open, with the full stop after it: the sentence brings its own.
const LOCAL_LINK = /https?:\/\/localhost(?::\d+)?\/(?:api\/upload\/download|share)\/[^\s<>()[\]"'`]*[^\s<>()[\]"'`.,;:!?*_]\.?/gi;

/** Words about to leave the dashboard, each such link in them replaced by `channelLine`'s sentence. */
export function withoutLocalLinks(text: string): string {
  return text.replace(LOCAL_LINK, (found) => {
    const url = found.replace(/\.$/, '');
    const name = getDb().prepare('SELECT filename FROM shared_files WHERE id = ?').pluck().get(sharedFileIdOf(url) ?? '') as string | undefined;
    return channelLine(url, name ?? 'the file');
  });
}

/** For a turn whose reply takes no shown files (it goes to a contact, or by a channel other than iMessage): what to tell the agent; else null. */
export function filesNotCarried(agentId: string): string | null {
  const addr = currentAddress(agentId);
  if (!addr || addr.deliveryChannel === 'dashboard') return null;
  if (answersAContact(addr)) return `They show to the owner, in the dashboard chat, and do not go to ${addr.name}. If ${addr.name} should have a file, write your words and ${fileHandoverWords(addr).trimEnd()}`;
  if (!['sms', 'email', 'teams'].includes(addr.deliveryChannel)) return null;
  return `This turn's reply goes by ${replyChannelWords(addr)}, which carries no files: they show only in the dashboard chat, `
    + 'so give the person a link to each file in your reply (share_file makes one and says where it opens).';
}

/** Where a link opens: from anywhere while the Cloudflare tunnel runs, else only on this Mac. */
export function linkReach(url: string): string {
  if (opensOnlyOnThisMac(url)) return 'No tunnel is running, so this link only works on this Mac. To open it from another device, start the Cloudflare tunnel from the dashboard and ask for the link again.';
  const reach = 'The Cloudflare tunnel is active, so this link opens from anywhere on the internet.';
  return getTunnelStatus().mode === 'named' ? reach
    : `${reach} Its address is temporary: the link stops working when the Dojo or its tunnel restarts, so tell whoever gets it.`;
}

/** For anything rendered INSIDE the dashboard: the absolute URL's host is only right on the
 * server's own machine, so a bare path is used; the route is auth-exempt by unguessable UUID. */
export function toDashboardPath(downloadUrl: string): string {
  return downloadUrl.replace(/^https?:\/\/[^/]+/, '');
}

/** File extension to MIME type. Where several extensions share a type, the first listed is the one to write. */
export const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.txt': 'text/plain', '.js': 'text/plain', '.ts': 'text/plain', '.py': 'text/plain', '.sh': 'text/plain',
  '.md': 'text/markdown', '.json': 'application/json', '.yaml': 'application/yaml', '.yml': 'application/yaml',
  '.csv': 'text/csv', '.html': 'text/html', '.htm': 'text/html', '.xml': 'application/xml',
  '.ics': 'text/calendar', '.eml': 'message/rfc822',
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.heic': 'image/heic', '.heif': 'image/heif',
  '.svg': 'image/svg+xml', '.zip': 'application/zip', '.tar': 'application/x-tar', '.gz': 'application/gzip',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mpeg': 'video/mpeg', '.mpg': 'video/mpeg',
  '.wmv': 'video/x-ms-wmv', '.3gp': 'video/3gpp', '.flv': 'video/x-flv', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** Register a file for sharing and return its full download URL. The engine, outside a tool call, passes the size. */
export function registerSharedFile(agentId: string, filePath: string, size?: number): string | null {
  try {
    const fileId = uuidv4();
    const filename = path.basename(filePath);
    const mimeType = MIME_BY_EXT[path.extname(filename).toLowerCase()] ?? 'application/octet-stream';
    const bytes = size ?? effectFs.statSync(filePath).size;
    const db = getDb();
    db.prepare(`
      INSERT OR IGNORE INTO shared_files (id, agent_id, file_path, filename, mime_type, size, created_at)
      VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
    `).run(fileId, agentId, filePath, filename, mimeType, bytes);
    return getDownloadUrl(fileId);
  } catch {
    return null;
  }
}

/** A link given to a person serves the file as it is now, from a copy of its own; the file itself is registered too,
 *  for the Files page. A file the download door refuses gets no copy: its link is refused there. */
export function registerLinkForPerson(agentId: string, filePath: string, size?: number): string | null {
  const live = registerSharedFile(agentId, filePath, size);
  if (!live || !canvasMayRead(filePath)) return live;
  try {
    return registerSharedFile(agentId, copyForLink(filePath), size ?? effectFs.statSync(filePath).size);
  } catch {
    return null;
  }
}

/** The shared file's id inside its download URL. */
export const sharedFileIdOf = (downloadUrl: string | null): string | undefined => downloadUrl?.match(/\/download\/([^/?#]+)/)?.[1];

/** THE SINGLE SOURCE for whether an agent may end its own lifecycle via complete_task:
 * apprentice classification, a task_id, or the Dreamer/Healer. Deliberately NOT keyed on
 * parent_agent: role agents spawned with a parent must not self-terminate. Gates the tool. */
export function agentCanSelfComplete(
  agentId: string,
  fields: { classification: string | null; task_id: string | null },
): boolean {
  return (
    fields.classification === 'apprentice' ||
    fields.task_id != null ||
    isDreamerAgent(agentId) ||
    isHealerAgent(agentId)
  );
}

/** Reads the agent row fresh, for callers that must re-check current DB state, not a snapshot. */
export function agentCanSelfCompleteById(agentId: string): boolean {
  const row = getDb()
    .prepare('SELECT classification, task_id FROM agents WHERE id = ?')
    .get(agentId) as { classification: string | null; task_id: string | null } | undefined;
  if (!row) return false;
  return agentCanSelfComplete(agentId, row);
}

export function permissionDeniedMessage(reason: string | undefined, agentId: string): string {
  // complete_task ends a spawned agent's lifecycle, so only invite it from agents that can self-complete.
  const canSelfComplete = agentCanSelfCompleteById(agentId);
  const steps = ["Try an alternative approach that doesn't require this permission"];
  if (canSelfComplete) {
    steps.push(`Call complete_task(status="blocked", summary="Need permission for: ${reason ?? 'this action'}") to report you are blocked`);
  }
  steps.push('Use send_to_agent to ask another agent that has the required permissions');
  if (!canSelfComplete) {
    steps.push(`Or tell ${userWords(currentAddress(agentId))} you are blocked so they can act`);
  }
  const numbered = steps.map((s, i) => `${i + 1}. ${s}`).join('\n');
  return `[BLOCKED] Permission denied: ${reason ?? 'not allowed'}\n\nThis operation is permanently blocked by your permission settings. Retrying will fail every time.\n\nInstead, you should:\n${numbered}`;
}

// The canvas-open cluster: six helpers answering "the agent wrote a file; does the user get
// to SEE it?", needed by every category that writes and unable to live in `agent/tools/index.ts`.
// The update ping below matches the dock on absolute path, so an in-place edit to a document
// the user is watching refreshes it with no manual step.
export function broadcastCanvasUpdate(agentId: string, filePath: string): void {
  try {
    broadcast({ type: 'canvas:updated', agentId, data: { path: filePath } });
  } catch { /* best effort, never let a UI ping break a file write */ }
}

// Everything the canvas can render. Drives the auto-open on write and the "Open in canvas"
// chip; documents, data, AND source/config files all auto-open.
const CANVAS_VIEWABLE_EXTS = new Set([
  '.html', '.htm', '.md', '.markdown', '.txt', '.text', '.json', '.csv',
  '.docx', '.xlsx', '.xls', '.xlsm', '.pdf', '.svg',
  '.js', '.ts', '.tsx', '.jsx', '.py', '.css', '.xml', '.yaml', '.yml',
  '.sh', '.sql', '.go', '.rs', '.java', '.c', '.cpp', '.h', '.toml',
]);

export function canvasMime(ext: string): string {
  switch (ext) {
    case '.pdf': return 'application/pdf';
    case '.html': case '.htm': return 'text/html';
    case '.json': return 'application/json';
    case '.csv': return 'text/csv';
    case '.docx': return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case '.xlsx': case '.xls': case '.xlsm': return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case '.md': case '.markdown': return 'text/markdown';
    default: return 'text/plain';
  }
}

// Queue an "Open in canvas" reference onto the agent's reply for a doc it just
// showed, so the user can re-open it from the chat after closing the canvas.
export function queueCanvasDocAttachment(agentId: string, filePath: string, downloadUrl: string | null): void {
  try {
    const ext = path.extname(filePath).toLowerCase();
    if (!CANVAS_VIEWABLE_EXTS.has(ext)) return;
    const fileId = sharedFileIdOf(downloadUrl);
    if (!fileId) return;
    const stat = effectFs.statSync(filePath);
    const category = ext === '.pdf' ? 'pdf'
      : ext === '.docx' || ext === '.xlsx' || ext === '.xls' || ext === '.xlsm' ? 'office'
      : 'text';
    queueCanvasDoc(agentId, {
      fileId,
      filename: path.basename(filePath),
      mimeType: canvasMime(ext),
      size: stat.size,
      path: filePath,
      category,
      openInCanvas: true,
    });
  } catch { /* best effort, never let a UI chip break a tool */ }
}

/** The canvas already shows this file: refresh it, and note that this turn showed it. */
function refreshShown(agentId: string, filePath: string): boolean {
  const cur = getCurrentCanvas(agentId);
  if (cur?.kind !== 'canvas' || cur.path !== filePath) return false;
  broadcastCanvasUpdate(agentId, filePath);
  if (cur.url) queueLinkArtifact(agentId, filePath, { url: cur.url }, 'shown');
  return true;
}

// Keep the canvas in sync after a write: a written page is checked first, and its problems go back
// to the agent with no open; else already showing this exact file, refresh; else AUTO-OPEN.
export async function syncCanvasAfterWrite(agentId: string, filePath: string): Promise<{ opened: boolean; problems?: string[]; warning?:string }> {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html' || ext === '.htm') {
    const { pageProblems } = await import('../canvas-view.js');
    const problems = await pageProblems(filePath);
    if(problems[0]?.startsWith('Page check unavailable'))return {...openFileInCanvas(agentId,filePath),warning:problems[0]};
    if (problems.length) return { opened: false, problems };
  }
  if (refreshShown(agentId, filePath)) return { opened: false };
  if (!CANVAS_VIEWABLE_EXTS.has(ext)) {
    broadcastCanvasUpdate(agentId, filePath);
    return { opened: false };
  }
  return openFileInCanvas(agentId, filePath);
}

// Open an on-disk file in the canvas (register, then dock:open), so Office documents
// "just appear" the way html/md/txt do via syncCanvasAfterWrite; a chip is not a preview.
export function openFileInCanvas(agentId: string, filePath: string): { opened: boolean } {
  try {
    if (!effectFs.existsSync(filePath)) return { opened: false };
    // Already showing this exact file (an in-place edit)? Refresh, don't re-open.
    if (refreshShown(agentId, filePath)) return { opened: true };
    const registered = registerSharedFile(agentId, filePath);
    if (!registered) return { opened: false };
    let url = registered;
    if (/\/api\/upload\/download\/[^?#]+/.test(url) && !/[?&]inline=1\b/.test(url)) {
      url += (url.includes('?') ? '&' : '?') + 'inline=1';
    }
    const title = path.basename(filePath);
    broadcast({ type: 'dock:open', agentId, data: { kind: 'canvas', url, title, path: filePath } });
    setCurrentCanvas(agentId, { kind: 'canvas', url, path: filePath, title });
    queueLinkArtifact(agentId, filePath, { url }, 'shown');
    return { opened: true };
  } catch {
    return { opened: false };
  }
}

// Pull the local save path out of an Office result (OneDrive has a file_id, no path) to
// auto-open or refresh the canvas. Upload names have no spaces, so the \S+ patterns are safe.
export function localOfficePathFromResult(result: string): string | null {
  const created = result.match(/created locally at (\/\S+\.(?:docx|xlsx|xls|xlsm|pptx))\s*\(\d+\s*bytes\)/i);
  if (created) return created[1];
  const saved = result.match(/\bSaved to (\/\S+\.(?:docx|xlsx|xls|xlsm))\./i);
  return saved ? saved[1] : null;
}
