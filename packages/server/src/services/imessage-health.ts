// Answers "can iMessage work on this Mac, and has the owner been told": the helper's control state and whether the
// Messages database opens, each with the one notice macOS raises; a send that works, a rebuild, or a reading poll clears it.
import fs from 'node:fs';
import path from 'node:path';
import { fullDiskAccessInstructions } from '@dojo/shared';
import { untilUserStop } from '../agent/stop-waiters.js';
import { tellOwner, ownerConditionCleared } from '../healer/owner-notices.js';
import { createLogger } from '../logger.js';
import { homeDir } from '../home.js';
import { timedOut, wasCutByTheStop, wasNeverStarted } from './imessage-run.js';
const logger = createLogger('imessage');
export const CHAT_DB_PATH = path.join(homeDir(), 'Library', 'Messages', 'chat.db');
export const IMSG_CONTROL_KEY = 'dep:imsg-permission'; // the owner card about imsg's leave to control Messages
const IMSG_STUCK = 'The iMessage helper (imsg) timed out on three sends in a row. macOS is most likely waiting for your leave for it to control Messages: at the Mac, look for a request on the screen, or open System Settings, Privacy & Security, Automation, and allow it to control Messages. Nothing is switched off: the next send tries again, and this notice ends by itself when a send goes out.';
let imsgControls: boolean | null = null;
export const imsgMayControl = (): boolean => imsgControls !== false;
// The notice may stand while imsg still runs (a time-out switches nothing off), so a success clears it unguarded.
const imsgCleared = (): void => { imsgControls = true; ownerConditionCleared(IMSG_CONTROL_KEY); };
const tellImsgStuck = (): void => { tellOwner(IMSG_CONTROL_KEY, IMSG_STUCK); };
export function noteImsgSend(err: unknown): void {
  if (err === null) { imsgCleared(); return; }
  const text = err instanceof Error ? err.message : String(err);
  if (!/timed out after|-1743\b|not authori[sz]ed to send apple events/i.test(text)) return;
  imsgControls = false; tellImsgStuck();
}
export function imsgRebuilt(): void { imsgControls = null; ownerConditionCleared(IMSG_CONTROL_KEY); }

// The one retry rule for a text run through the helper: a time-out is not the end, and the notice is raised here only.
const IMSG_REFUSAL = /-1743\b|not authori[sz]ed to send apple events/i; // macOS said no leave: this text certainly did not go
const IMSG_TRIES = 3;
const IMSG_WAIT_MS = 60_000; // a minute for Messages to hand the text over before it is tried again
/** Runs one imsg text send, up to three tries in all. After a time-out it waits a minute and asks `found` (a look
 *  into Messages since the first try) whether the text went anyway; only when it did not is imsg run again. A
 *  success, or a text already in Messages, ends the stuck notice; the third time-out tells the owner once. A Stop
 *  or a macOS refusal ends the tries at once, the Stop also during the wait. */
export async function runImsgSend(agentId: string | undefined, attempt: () => Promise<unknown>, found: (sinceMs: number) => boolean): Promise<void> {
  const sinceMs = Date.now(); // one look-up sees everything from the first try on
  for (let tried = 1; ; tried++) {
    try { await attempt(); imsgCleared(); return; }
    catch (err) {
      if (wasCutByTheStop(err) || wasNeverStarted(err)) throw err; // the owner's Stop, not a broken helper
      const text = err instanceof Error ? err.message : String(err);
      if (IMSG_REFUSAL.test(text)) { tellImsgStuck(); throw err; } // it certainly did not go: tell at once, never retry
      if (!timedOut(err)) throw err;
      if (tried === IMSG_TRIES) { tellImsgStuck(); throw err; } // three tries, and the owner hears about it once
      const stop = agentId === undefined ? null : untilUserStop(agentId);
      const stopped = await new Promise<boolean>((wake) => {
        const timer = setTimeout(wake, IMSG_WAIT_MS, false);
        void stop?.stopped.then(() => { clearTimeout(timer); wake(true); });
      });
      stop?.dispose();
      if (stopped) throw Object.assign(new Error("not tried again, ended by the owner's Stop"), { cutByTheStop: true });
      if (found(sinceMs)) { imsgCleared(); return; } // it went after all: sending again would hand it twice
    }
  }
}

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
