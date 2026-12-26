// The canvas copy of a OneDrive Word or Excel file: one per file, its folder fixed by the id, named as the document.

import { createHash } from 'node:crypto';
// The follower below writes after its tool call has ended, where the facade refuses every write.
import fs from 'node:fs';
import path from 'node:path';
import * as effectFs from '../agent/effects/fs.js';
import { broadcastCanvasUpdate } from '../agent/tools/util.js';
import { getCurrentCanvas } from '../agent/canvas-state.js';
import { homeDir } from '../home.js';
import { officeLocalPath } from './office-local-path.js';
import { officeAccount, getFileMeta, downloadFileBytes } from './tools-office.js';

// Excel saves a Workbook API edit into the file some time after it answers, so the file is looked at again.
const LOOKS_MS = [2_000, 4_000, 8_000, 16_000, 30_000, 60_000];
/** The newest follower or write on each file: an older one writes nothing more. */
const newest = new Map<string, symbol>();

/** Call with the tool's result: the path of the file's copy on this Mac; false when the canvas is left on an older one. */
export async function oneDriveCopy(agentId: string, args: Record<string, unknown>, result: string): Promise<string | false | null> {
  const account = officeAccount(args);
  if ('error' in account || !account.id || officeLocalPath(args)) return null;
  const given = typeof args.file_id === 'string' ? args.file_id.trim() : '';
  const id = given || result.match(/^File ID: (\S+)$/m)?.[1];
  if (!id || !result.includes(id)) return null;
  const mine = Symbol();
  const dir = path.join(homeDir(), '.dojo', 'uploads', agentId, 'onedrive', createHash('sha256').update(id).digest('hex').slice(0, 16));
  const look = () => getFileMeta(id, account.id, agentId, account.drive);
  const read = () => downloadFileBytes(id, account.id, agentId, account.drive);
  try {
    const now = await look();
    const copy = path.join(dir, path.basename(now.name));
    const excelEdit = given !== '' && /\.xls[xm]?$/i.test(copy);
    const held = excelEdit && effectFs.existsSync(copy);
    if (!held) {
      const bytes = await read();
      effectFs.mkdirSync(dir, { recursive: true });
      effectFs.writeFileSync(copy, bytes);
    }
    newest.set(id, mine);
    if (excelEdit) void follow(held ? null : now.cTag);
    return copy;

    async function follow(taken: string | null | undefined): Promise<void> {
      for (const wait of LOOKS_MS) {
        await new Promise((done) => setTimeout(done, wait).unref());
        if (newest.get(id!) !== mine) return;
        try {
          const { cTag } = await look();
          if (cTag === taken) continue;
          const bytes = await read();
          if (newest.get(id!) !== mine) return;
          fs.writeFileSync(copy, bytes);
          taken = cTag;
          broadcastCanvasUpdate(agentId, copy);
        } catch { /* the next look tries again */ }
      }
    }
  } catch { // the document is made all the same
    return getCurrentCanvas(agentId)?.path?.startsWith(dir + path.sep) ? false : null;
  }
}
