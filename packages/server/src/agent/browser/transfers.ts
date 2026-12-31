import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Download } from 'playwright';
import { outsideSpan } from '../../tools/external-content.js';
import { BrowserFault } from './observe.js';

import { UPLOAD_FILE_CAP_BYTES as limit } from '@dojo/shared';
export function fileType(name: string) {
  const types: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.txt': 'text/plain',
    '.csv': 'text/csv',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.json': 'application/json',
  };
  return types[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
}
export async function uploadPayload(file: string) {
  const io = await import('../effects/fs.js');
  const payload = io.checkedUpload(file);
  if (!payload.size || payload.size > limit)
    throw new BrowserFault('Choose one nonempty file within the Dojo file size limit (' + limit + ' bytes).');
  return payload;
}

type Transfer = {
  id: string;
  tab: string;
  name: string;
  state: 'receiving' | 'ready' | 'failed';
  file?: Download;
  size?: number;
  reason?: string;
  delivered?: boolean;
  cancel: () => void;
};
export class Transfers {
  private readonly entries = new Map<string, Transfer>();
  private disposed = false;

  receive(download: Download, tab: string) {
    if (this.disposed) {
      void download
        .cancel()
        .then(() => download.delete())
        .catch(() => { });
      return 'Browser session ended.';
    }
    const name =
      path
        .basename(download.suggestedFilename())
        .replace(/[^\w. -]/g, '_')
        .slice(0, 125) || 'download';
    const id = 'd' + randomUUID().slice(0, 8);
    const cancel = () => {
      void download.cancel().catch(() => { });
    };
    const item: Transfer = { id, tab, name, state: 'receiving', cancel };
    this.entries.set(id, item);
    void this.collect(item, download);
    return 'Download ' + id + ' started. Check downloads.';
  }

  private async collect(item: Transfer, file: Download) {
    try {
      let size = 0,
        header = Buffer.alloc(0);
      for await (const piece of await file.createReadStream()) {
        if (this.disposed) throw Error();
        size += piece.length;
        if (size > limit) {
          item.reason = 'Exceeds Dojo file size limit of ' + limit + ' bytes.';
          throw Error();
        }
        if (header.length < 5) header = Buffer.concat([header, piece.subarray(0, 5 - header.length)]);
      }
      if (!size || (await file.failure()) || this.disposed) throw Error();
      if (fileType(item.name) === 'application/pdf' && header.toString() !== '%PDF-') {
        item.reason = 'File is not a PDF.';
        throw Error();
      }
      // Chromium owns the spool until the session ends. Reopen the file only when requested.
      item.file = file;
      item.size = size;
      item.state = 'ready';
    } catch {
      item.state = 'failed';
      item.reason ??= 'Download failed or empty. Check the site.';
      item.cancel();
      await file.delete().catch(() => { });
    }
  }
  summary() {
    return (
      Array.from(this.entries.values(), (e) =>
        [e.id, e.tab, e.state, e.size, e.reason, e.delivered ? 'queued' : '', outsideSpan(e.name)]
          .filter(Boolean)
          .join(' '),
      ).join('\n') || 'No downloads in this session.'
    );
  }
  async finish(agentId: string, id: string, signal: AbortSignal, destination?: string) {
    const e = this.entries.get(id);
    if (!e?.file || e.state !== 'ready') throw new BrowserFault('Download unavailable. Check downloads first.');
    const file = e.file;
    signal.throwIfAborted();
    if (destination) {
      const io = await import('../effects/fs.js');
      signal.throwIfAborted();
      const source = await file.createReadStream();
      try {
        await io.createCompleteFile(destination, source, signal);
      } catch (err) {
        if (signal.aborted) throw err;
        throw new BrowserFault(/already exists|EEXIST/i.test(String(err)) ? 'Destination exists. Choose a new filename.' :
          /ENOENT/i.test(String(err)) ? 'Missing destination folder. Create it first.' : 'Could not save. Check folder permissions and disk space.');
      } finally {
        source.destroy();
      }
      (await import('../tools/util.js')).auditLog(agentId, 'file_write', destination, 'success', `${e.size} bytes saved from the browser`);
      return 'Saved a new file (' + e.size + ' bytes).';
    }
    const { turnContext } = await import('../turn-context.js');
    const turn = turnContext(agentId);
    const address = turn?.address;
    if (
      !turn ||
      !address ||
      !(address.isOwner || address.kind === 'engine') ||
      !['dashboard', 'voice'].includes(address.deliveryChannel)
    )
      throw new BrowserFault('Private delivery requires an owner dashboard turn. Use save_download to keep the file on this Mac.');
    if (e.delivered) return 'Already queued for the owner.';
    const { copyUpload } = await import('../../gateway/upload-store.js');
    const { queuePendingAttachments } = await import('../pending-attachments.js');
    signal.throwIfAborted();
    const spool = await file.path();
    signal.throwIfAborted();
    if (!spool) throw new BrowserFault('The download has ended.');
    const upload = await copyUpload(agentId, spool, e.name, fileType(e.name));
    if (!upload) throw new BrowserFault('Private storage failed.');
    signal.throwIfAborted();
    if (turnContext(agentId) !== turn || turn.address !== address) throw new BrowserFault('Delivery context changed.');
    queuePendingAttachments(agentId, [upload]);
    e.delivered = true;
    return 'Private attachment queued for your answer. No share link created.';
  }
  clear() {
    this.disposed = true;
    for (const e of this.entries.values()) {
      if (e.state === 'receiving') e.cancel();
      if (e.file) void e.file.delete().catch(() => { });
      e.file = undefined;
    }
    this.entries.clear();
  }
}
