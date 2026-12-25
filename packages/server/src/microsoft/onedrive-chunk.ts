// The one place bytes travel between this Mac and OneDrive: an upload is one PUT when the file fits in
// it, an upload session otherwise; a download is one GET.
// Every fragment of a session except the last must be a multiple of 320 KiB (327,680 bytes), per
// "Upload large files with an upload session" in the Graph docs.

import * as fs from 'node:fs';
import { graphFetch } from './client.js';

export const ONEDRIVE_CHUNK_BYTES = 320 * 1024 * 12; // 3,932,160
export const SIMPLE_UPLOAD_MAX_BYTES = 4 * 1024 * 1024; // at most this, the file goes up in one PUT

export interface DriveUploadItem { id?: string; name?: string; webUrl?: string }
export type DriveUploadResult = { ok: true; item: DriveUploadItem } | { ok: false; error: string };

// Read one piece of an open file so a big file is never held whole; shorter than `size` when the file ends early.
function readSlice(fd: number, offset: number, size: number): Buffer {
  const buf = Buffer.alloc(size);
  return buf.subarray(0, fs.readSync(fd, buf, 0, size, offset));
}

/** Send the file to `<itemPath>:/content` in one PUT, or through an upload session in 320 KiB-multiple
 *  pieces when it does not fit in one. A Buffer source carries the bytes; a string source is a local
 *  path, held open so every piece is of one file; a file that changes meanwhile ends the upload. `onConflict`:
 *  what happens to a file of that name already there. `prefix` is what drivePrefix returns. `agentId` may be
 *  undefined (plumbing, no stop), as in graphFetch. */
export async function uploadDriveFile(
  agentId: string | undefined, token: string, prefix: string, folderId: string | undefined,
  fileName: string, source: Buffer | string, contentType = 'application/octet-stream',
  onConflict: 'replace' | 'rename' = 'replace',
): Promise<DriveUploadResult> {
  const itemPath = folderId
    ? `${prefix}items/${encodeURIComponent(folderId)}:/${encodeURIComponent(fileName)}`
    : `${prefix}root:/${encodeURIComponent(fileName)}`;
  let fd: number | undefined;
  try {
    if (!Buffer.isBuffer(source)) fd = fs.openSync(source, 'r');
    const opened = fd === undefined ? undefined : fs.fstatSync(fd);
    const fileSize = opened?.size ?? source.length;
    if (fileSize <= SIMPLE_UPLOAD_MAX_BYTES) {
      const body = Buffer.isBuffer(source) ? source : fs.readFileSync(fd!);
      // The one-PUT deadline grows with the body: 60s base plus 30s per MB, at most 5 minutes.
      const deadline = Math.min(60_000 + Math.ceil(fileSize / (1024 * 1024)) * 30_000, 5 * 60_000);
      const resp = await graphFetch(agentId, `https://graph.microsoft.com/v1.0/${itemPath}:/content${onConflict === 'rename' ? '?@microsoft.graph.conflictBehavior=rename' : ''}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': contentType },
        body,
        signal: AbortSignal.timeout(deadline),
      });
      if (!resp.ok) return { ok: false, error: `Error uploading to OneDrive: ${(await resp.text()).slice(0, 200)}` };
      return { ok: true, item: await resp.json() as DriveUploadItem };
    }
    const sessionResp = await graphFetch(agentId, `https://graph.microsoft.com/v1.0/${itemPath}:/createUploadSession`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': onConflict, name: fileName } }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!sessionResp.ok) return { ok: false, error: `Error creating upload session: ${(await sessionResp.text()).slice(0, 200)}` };
    const session = await sessionResp.json() as { uploadUrl?: string };
    if (!session.uploadUrl) return { ok: false, error: 'Error: no upload URL returned from OneDrive' };

    let offset = 0;
    let finalData: DriveUploadItem | null = null;
    while (offset < fileSize) {
      const chunkSize = Math.min(ONEDRIVE_CHUNK_BYTES, fileSize - offset);
      const chunk = Buffer.isBuffer(source)
        ? source.subarray(offset, offset + chunkSize)
        : readSlice(fd!, offset, chunkSize);
      const now = opened && offset + chunkSize === fileSize ? fs.fstatSync(fd!) : opened;
      if (chunk.length < chunkSize || now?.size !== opened?.size || now?.mtimeMs !== opened?.mtimeMs) {
        return { ok: false, error: `Error: "${fileName}" was changed on this Mac during the upload, so the upload was stopped and OneDrive has no new copy. Upload it again when nothing is writing to it.` };
      }
      const chunkResp = await graphFetch(agentId, session.uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Length': String(chunkSize),
          'Content-Range': `bytes ${offset}-${offset + chunkSize - 1}/${fileSize}`,
        },
        body: chunk,
        signal: AbortSignal.timeout(120_000),
      });
      if (!chunkResp.ok && chunkResp.status !== 202) {
        return { ok: false, error: `Error uploading chunk at offset ${offset}: ${(await chunkResp.text()).slice(0, 200)}` };
      }
      if (chunkResp.status === 201 || chunkResp.status === 200) {
        finalData = await chunkResp.json() as DriveUploadItem;
      }
      offset += chunkSize;
    }
    if (!finalData) return { ok: false, error: 'Error: upload ended without OneDrive confirming the file' };
    return { ok: true, item: finalData };
  } catch (err) {
    return { ok: false, error: `Error uploading to OneDrive: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export type DriveDownloadResult = { ok: true; bytes: Buffer } | { ok: false; status: number; detail: string };

/** Pull the bytes of `<prefix>items/<itemId>/content` down in one GET. `prefix` is what drivePrefix returns.
 *  A failed answer carries its status and the first 200 characters of its text. `sizeInBytes` is the item's
 *  size when the caller already knows it. `agentId` may be undefined (plumbing, no stop), as in graphFetch. */
export async function downloadDriveFile(
  agentId: string | undefined, token: string, prefix: string, itemId: string, sizeInBytes?: number,
): Promise<DriveDownloadResult> {
  // The one-GET deadline follows the upload rule from a 30s base: 30s per MB when the size is known, at most 5 minutes.
  const deadline = sizeInBytes
    ? Math.min(30_000 + Math.ceil(sizeInBytes / (1024 * 1024)) * 30_000, 5 * 60_000)
    : 30_000;
  const resp = await graphFetch(agentId, `https://graph.microsoft.com/v1.0/${prefix}items/${encodeURIComponent(itemId)}/content`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(deadline),
  });
  if (!resp.ok) return { ok: false, status: resp.status, detail: (await resp.text().catch(() => '')).slice(0, 200) };
  return { ok: true, bytes: Buffer.from(await resp.arrayBuffer()) };
}
