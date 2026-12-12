// Answers "can iMessage work on this Mac, and has the owner been told": the helper's control state and whether the
// Messages database opens, each with the one notice macOS raises; a send that works, a rebuild, or a reading poll clears it.
import fs from 'node:fs';
import path from 'node:path';
import { fullDiskAccessInstructions } from '@dojo/shared';
import { tellOwner, ownerConditionCleared } from '../healer/owner-notices.js';
import { createLogger } from '../logger.js';
import { homeDir } from '../home.js';
const logger = createLogger('imessage');
export const CHAT_DB_PATH = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
export const IMSG_CONTROL_KEY = 'dep:imsg-permission'; // the key the old card used, so a row on an upgraded box is not orphaned
const IMSG_STUCK = 'The iMessage helper (imsg) waited for macOS and was stopped, so files sent by iMessage are not going out (texts still go). macOS is most likely waiting for your leave for it to control Messages: at the Mac, look for a request on the screen, or open System Settings, Privacy & Security, Automation, and allow it to control Messages. This notice ends by itself when the next file goes out.';
let imsgControls: boolean | null = null;
export const imsgMayControl = (): boolean => imsgControls !== false;
export function noteImsgSend(err: unknown): void {
  if (err === null) { if (imsgControls !== true) { imsgControls = true; ownerConditionCleared(IMSG_CONTROL_KEY); } return; }
  const text = err instanceof Error ? err.message : String(err);
  if (!/timed out after|-1743\b|not authori[sz]ed to send apple events/i.test(text)) return;
  imsgControls = false; tellOwner(IMSG_CONTROL_KEY, IMSG_STUCK);
}
export function imsgRebuilt(): void { imsgControls = null; ownerConditionCleared(IMSG_CONTROL_KEY); }

export const MESSAGES_READ_KEY = 'dep:imessage-read';
let readable: boolean | null = null;
export const messagesReadNow = (): boolean | null => readable;
/** Does the database open for reading right now? */
export function messagesReadable(): boolean { try { fs.closeSync(fs.openSync(CHAT_DB_PATH, 'r')); return true; } catch { return false; } }
/** The poll's verdict on opening chat.db: one telling while it fails, ended by the first success. */
export function noteMessagesRead(ok: boolean, why?: string): void {
  if (readable === ok) return;
  readable = ok;
  if (ok) { logger.info('Messages database readable'); ownerConditionCleared(MESSAGES_READ_KEY); return; }
  logger.warn('Messages database cannot be opened; incoming iMessages stop until it can', { why });
  tellOwner(MESSAGES_READ_KEY, 'The Dojo cannot open the Messages database on this Mac, so incoming iMessages are not reaching your agent (sending still works). Usually macOS took away Full Disk Access, which can happen after an update. '
    + fullDiskAccessInstructions(process.execPath) + ' This notice ends by itself once the messages can be read.');
}