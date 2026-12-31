// iMessage bridge: polls chat.db for inbound texts and attachments and sends outbound messages.

import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../db/connection.js';
import { setConfigValue } from '../config/config-value.js';
import { createLogger } from '../logger.js';
import { getPrimaryAgentId } from '../config/platform.js';
import { dojoVoice, tellAgentOwnerAlertSent, type ToldSendOutcome } from '../agent/dojo-voice.js';
import { getAgentRuntime } from '../agent/runtime.js';
import { untilUserStop } from '../agent/stop-waiters.js';
import { beforeTitles } from '../work/title-order.js';
import { turnContext } from '../agent/turn-context.js';
import { v4 as uuidv4 } from 'uuid';
import Database from 'better-sqlite3';
import { scrubTechnicalDetail } from '../agent/v2/error-format.js';
import { appleMessageDateToUnixMs } from './imessage-date.js';
import { sanitizeForIMessage } from './imessage-sanitize.js';
import { recordAtDoor, withOutboundAsync, withOutboundAsyncIfAbsent, PLATFORM_SENDER, recordedId } from '../agent/v2/outbound.js';
import { toldWords } from '../healer/owner-notices.js';
import { runMessagesProgram, wasCutByTheStop, wasNeverStarted, timedOut, getImsgPath, IMSG_CANDIDATE_PATHS } from './imessage-run.js';
import { CHAT_DB_PATH, messagesReadNow, noteMessagesRead, runImsgSend } from './imessage-health.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  type SafeSender, parseSafeSenders, findSafeSenderByAddress, ownerIMessageRecord, recipientKind,
} from './safe-senders.js';
import { messageWords } from './imessage-words.js';
import { fileInMessagesSince, fileVerdictSince, messagesVerdictSince, type MessagesVerdict } from './imessage-sent-check.js';
import { stripAttachmentPlaceholder, isMessageAttachmentReady, fetchImessageAttachments, describeUnreadyAttachments } from './imessage-attachments.js';
import { maybeSendBusyAck } from './imessage-busy-line.js';
import { processInboundIMessage } from './imessage-inbound.js';

// Attachment-readiness race: the file can land seconds after its chat.db row, so before advancing past a message
// that claims attachments every file must be on disk; else it alone waits, up to MAX_ATTACHMENT_RETRIES (~60 s).

const MAX_ATTACHMENT_RETRIES = 12;
const deferredAttachmentRetries = new Map<number, number>();

const logger = createLogger('imessage');

// Records, parser and owner rule live in `./safe-senders.ts`: the one reader of who the owner is on iMessage.
export {
  type SharingLevel, SHARING_LEVELS, type SafeSender, parseSafeSenders, addressesMatch,
  findSafeSenderByAddress,
} from './safe-senders.js';

let pollTimer: ReturnType<typeof setInterval> | null = null;
let approvedSenders: SafeSender[] = [];
/** The last row handled; null until Messages was first read, and that first read only finds where to begin. */
let lastSeenRowId: number | null = null;
const POLL_INTERVAL_MS = 5000;

// Offline replay: after days offline the cursor is stale. Stale safe-sender rows are INGESTED as notes (real send
// time, swept from the waiting set: no wake, command or auto-reply).
const IMESSAGE_MAX_REPLAY_AGE_MS = 48 * 60 * 60 * 1000;

// True while pollMessages is mid-flight: the next tick is skipped so two polls never read chat.db or advance
// lastSeenRowId concurrently. Turn serialization is the runtime's job (activeRuns + pendingWakeups).
let pollInFlight = false;

// Bounded retry for rows whose persist INSERT failed: the cursor never advances past an unpersisted row, but after
// MAX_PERSIST_RETRIES polls it advances with a loud error so an always-failing row cannot wedge the bridge.
const MAX_PERSIST_RETRIES = 12;
const persistRetries = new Map<number, number>();

// Sync-re-insert dedup: iCloud sync can re-insert an old message under a fresh, higher ROWID. A bounded ring of
// recently processed chat.db `guid`s skips them, mirrored into `config` so a restart keeps it.
const RECENT_GUID_LIMIT = 200;
const RECENT_GUIDS_CONFIG_KEY = 'imessage_recent_guids';
let recentGuids: string[] = []; // insertion order, oldest first
let recentGuidSet = new Set<string>();
let recentGuidsLoaded = false;

// A reply goes to the sender of the message it answers, read from the turn's address (the one record of who the turn talks to).
// A turn with no person address resolves no recipient.

/** The TURN's iMessage counterparty only, no last-inbound fallback; null means the caller must refuse to guess. */
export function getTurnScopedImRecipient(agentId: string): string | null {
  // Read from the turn's ADDRESS (the one record of who this turn talks to), not a second field.
  const a = turnContext(agentId)?.address;
  return a && a.kind === 'person' && a.inboundChannel === 'imessage' && a.senderId ? a.senderId : null;
}

export { stripSystemTags } from '../agent/v2/reply-words.js';

function loadLastSeenRowId(): number | null {
  const row = getDb().prepare(`SELECT value FROM config WHERE key = 'imessage_last_rowid'`).get() as { value: string } | undefined;
  const saved = parseInt(row?.value ?? '', 10);
  return Number.isNaN(saved) ? null : saved;
}

const highestRowIdOf = (chatDb: Database.Database): number =>
  (chatDb.prepare('SELECT MAX(ROWID) AS maxId FROM message').get() as { maxId: number | null }).maxId ?? 0;

function saveLastSeenRowId(rowId: number): void {
  try {
    setConfigValue('imessage_last_rowid', String(rowId));
  } catch (err) {
    logger.error('Failed to save last seen rowid', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// Loads the persisted recent-guid ring once per process; a missing or garbled value starts empty.
function loadRecentGuids(): void {
  if (recentGuidsLoaded) return;
  recentGuidsLoaded = true;
  try {
    const db = getDb();
    const row = db.prepare(`SELECT value FROM config WHERE key = ?`).get(RECENT_GUIDS_CONFIG_KEY) as { value: string } | undefined;
    if (!row) return;
    const parsed: unknown = JSON.parse(row.value);
    if (!Array.isArray(parsed)) return;
    recentGuids = parsed.filter((g): g is string => typeof g === 'string').slice(-RECENT_GUID_LIMIT);
    recentGuidSet = new Set(recentGuids);
  } catch (err) {
    logger.warn('Failed to load recent iMessage guids, starting empty', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// Records a guid as processed and persists the trimmed ring; a guid already in the set is a no-op.
function rememberProcessedGuid(guid: string | null): void {
  if (!guid || recentGuidSet.has(guid)) return;
  recentGuids.push(guid);
  recentGuidSet.add(guid);
  while (recentGuids.length > RECENT_GUID_LIMIT) {
    const evicted = recentGuids.shift();
    if (evicted !== undefined) recentGuidSet.delete(evicted);
  }
  try {
    setConfigValue(RECENT_GUIDS_CONFIG_KEY, JSON.stringify(recentGuids));
  } catch (err) {
    logger.warn('Failed to persist recent iMessage guids', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function pollMessages(): Promise<void> {
  if (!pollTimer) return;   // stopped: nothing is read, nothing is passed over
  // The list as it stood when this poll began: a stop (which empties the live list) or a quick
  // restart mid-batch must not make this poll judge its remaining texts against a different list.
  const sendersThisPoll = approvedSenders;
  if (pollInFlight) return;
  pollInFlight = true;
  let resume: (() => void) | undefined;

  try {
    // Open the Messages database read-only
    const chatDb = new Database(CHAT_DB_PATH, { readonly: true, fileMustExist: true });
    noteMessagesRead(true);

    resume = beforeTitles(getPrimaryAgentId());
    let woke = false;
    // Per sender: the conversation and every text owed a busy line; sent after the pass, before the wake that may start a new turn.
    const busyLines = new Map<string, { conversationId: string | null; texts: string[] }>();
    try {
      if (lastSeenRowId === null) {
        lastSeenRowId = highestRowIdOf(chatDb);
        saveLastSeenRowId(lastSeenRowId);
        logger.info('Messages read for the first time: only texts after this are taken', { lastSeenRowId });
        return;
      }
      // Every text after the cursor is read, whoever sent it; a sender not approved at THIS moment is recorded as a
      // notice, never delivered, so a removed sender's texts never wake the agent later. No text filter: image-only rows hold U+FFFC.

      // Also selects associated_message_type, item_type and guid, which the filters below use.
      const messages = chatDb.prepare(`
        SELECT m.ROWID, m.text, m.attributedBody, m.is_from_me, m.date, m.cache_has_attachments,
               COALESCE(m.associated_message_type, 0) AS associated_message_type,
               COALESCE(m.item_type, 0) AS item_type, m.guid, c.chat_identifier
        FROM message m
        JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
        JOIN chat c ON c.ROWID = cmj.chat_id
        WHERE m.ROWID > ?
          AND m.is_from_me = 0
        ORDER BY m.ROWID ASC
        LIMIT ${RECENT_GUID_LIMIT}
      `).all(lastSeenRowId) as Array<{
        ROWID: number;
        text: string | null;
        attributedBody: Buffer | null;
        is_from_me: number;
        date: number;
        cache_has_attachments: number;
        associated_message_type: number;
        item_type: number;
        guid: string | null;
        chat_identifier: string;
      }>;

      // A rebuilt or restored database can end below the saved cursor; land on its last row so the next poll reads above it.
      if (messages.length === 0) {
        const highestRowId = highestRowIdOf(chatDb);
        if (lastSeenRowId > highestRowId) {
          logger.warn('iMessage saved cursor past the database end, set back to it', { savedCursor: lastSeenRowId, highestRowId });
          lastSeenRowId = highestRowId;
          saveLastSeenRowId(highestRowId);
        }
      }

      // Advance-after-persist: a row's cursor advances in exactly one of two places: (a) a deliberate skip path
      // (empty reaction row, handled command, persist given up after retries) via advancePastRow, or
      // (b) the persist path, inside the SAME SQLite transaction as the message INSERT. A crash before the commit
      // leaves no row and an unmoved cursor (re-read); a crash after it leaves both durable and the boot re-drain
      // serves the waiting row, so the cursor is never past an unpersisted message.
      // While a row waits for its file, the rows after it are handled, but the cursor stays before the waiting row and
      // the guid ring passes over the handled ones on the next read (so a read is never longer than the ring).
      let fileAwaited = false;
      const advancePastRow = (rowId: number): void => {
        if (fileAwaited) return;
        lastSeenRowId = rowId;
        saveLastSeenRowId(rowId);
        deferredAttachmentRetries.delete(rowId);
        persistRetries.delete(rowId);
      };

      for (const msg of messages) {
        if (!pollTimer) {
          logger.info('iMessage poll cut short: the bridge was stopped mid-batch; remaining texts stay for the next start');
          break;
        }
        // Offline replay is ingested as a note. An undeterminable age (null) is processed normally: dropping a real text is worse.
        const sentAtMs = appleMessageDateToUnixMs(msg.date);
        const isStaleReplay = sentAtMs !== null && Date.now() - sentAtMs > IMESSAGE_MAX_REPLAY_AGE_MS;
        // Some texts carry their words only in the attributedBody blob (text NULL): decode once for the skips and the body.
        const words = messageWords(msg.text, msg.attributedBody);

        // Contentless-artifact filter: tapbacks, edits, unsends and stickers (associated_message_type 2000-3007) and
        // group/system events (item_type != 0) carry nothing to read, and forwarding them makes a hollow envelope. Drop
        // them and advance the cursor (a consumed skip) BEFORE the attachment gate so they never trigger deferral or copying.
        if (msg.associated_message_type !== 0) {
          logger.debug('iMessage skipped, reaction/edit/unsend artifact row (advancing cursor past it)', {
            rowid: msg.ROWID,
            associatedMessageType: msg.associated_message_type,
          });
          advancePastRow(msg.ROWID);
          continue;
        }
        if (msg.item_type !== 0) {
          logger.debug('iMessage skipped, non-message system/group event (advancing cursor past it)', {
            rowid: msg.ROWID,
            itemType: msg.item_type,
          });
          advancePastRow(msg.ROWID);
          continue;
        }
        if (stripAttachmentPlaceholder(words) === '' && msg.cache_has_attachments === 0) {
          logger.debug('iMessage skipped, empty text with no attachments (advancing cursor past it)', {
            rowid: msg.ROWID,
          });
          advancePastRow(msg.ROWID);
          continue;
        }

        // Sync-re-insert dedup: an iCloud re-insert of an already forwarded message (fresh ROWID, same guid) is skipped and
        // the cursor advances. Before the attachment gate so a long-gone attachment file cannot wedge it.
        if (msg.guid && recentGuidSet.has(msg.guid)) {
          logger.debug('iMessage skipped, guid already processed (likely iCloud sync re-insert, advancing cursor past it)', {
            rowid: msg.ROWID,
            guid: msg.guid,
          });
          advancePastRow(msg.ROWID);
          continue;
        }

        // Not approved now (never was, or removed): a person's text is recorded without its attachments, a group chat
        // is passed over; neither wakes the agent.
        const approved = !!findSafeSenderByAddress(sendersThisPoll, msg.chat_identifier);
        if (!approved && !/@|^\+?\d/.test(msg.chat_identifier)) {
          advancePastRow(msg.ROWID);
          continue;
        }

        // Attachment-readiness gate: if chat.db claims attachments that are not there yet, leave this row for the next
        // poll to retry, bounded by MAX_ATTACHMENT_RETRIES.
        const flagged = msg.cache_has_attachments === 1;
        if (approved && flagged) {
          const readiness = isMessageAttachmentReady(chatDb, msg.ROWID);
          if (!readiness.ready) {
            const retries = (deferredAttachmentRetries.get(msg.ROWID) ?? 0) + 1;
            if (retries < MAX_ATTACHMENT_RETRIES) {
              deferredAttachmentRetries.set(msg.ROWID, retries);
              logger.info('iMessage attachment not ready, deferring to next poll', {
                rowid: msg.ROWID,
                retry: retries,
                maxRetries: MAX_ATTACHMENT_RETRIES,
                reason: readiness.reason,
              });
              fileAwaited = true;
              continue;
            }
            // Give up: process the message without attachments so a broken download cannot wedge the bridge.
            logger.warn('iMessage attachment never became ready, processing without it', {
              rowid: msg.ROWID,
              retriesAttempted: retries,
              reason: readiness.reason,
            });
            deferredAttachmentRetries.delete(msg.ROWID);
          }
        }

        const sender = msg.chat_identifier;
        const primaryId = getPrimaryAgentId();

        const cleanedText = stripAttachmentPlaceholder(words);

        // Each attachment is copied to the agent's uploads, or only mentioned when that is not possible.
        const attachmentResult = approved ? await fetchImessageAttachments(chatDb, msg.ROWID, primaryId)
          : { uploadedFiles: [], mentionedAttachments: describeUnreadyAttachments(chatDb, msg.ROWID, flagged, 'not opened: the sender is not on the approved list') };

        // A file that is not on this Mac is still told, so the model asks for a resend instead of guessing.
        if (approved) attachmentResult.mentionedAttachments.push(...describeUnreadyAttachments(chatDb, msg.ROWID, flagged));

        const totalAttachmentCount = attachmentResult.uploadedFiles.length + attachmentResult.mentionedAttachments.length;

        // Skip rows that are neither text nor any attachment (reactions, typing indicators).
        if (!cleanedText && totalAttachmentCount === 0) {
          logger.debug('iMessage skipped, no text and no attachments of any kind', {
            rowid: msg.ROWID,
          });
          advancePastRow(msg.ROWID); // deliberate skip, advance as before
          continue;
        }

        logger.info('iMessage received', {
          from: approved ? recipientKind(sender) : 'a sender not on the list',
          textLength: cleanedText.length,
          uploaded: attachmentResult.uploadedFiles.length,
          mentioned: attachmentResult.mentionedAttachments.length,
        });


        // Command intercept and dispatch run through the ONE inbound processor. The poll loop owns the
        // chat.db cursor: it hands over the ROWID and retries persist failures here.
        let inboundOutcome;
        try {
          inboundOutcome = await processInboundIMessage({
            sender,
            cleanedText,
            attachmentResult,
            advanceRowId: fileAwaited ? null : msg.ROWID,
            // A stale reconnect replay is ingested as a note, never a turn.
            wakeAgent: !isStaleReplay,
            externalMessageId: (msg as { guid?: string | null }).guid ?? null,
            staleSentAtIso: isStaleReplay && sentAtMs !== null ? new Date(sentAtMs).toISOString() : null,
            sentAtMs,
            overtaken: messages.some(m => m.ROWID > msg.ROWID && m.chat_identifier === sender && m.guid !== null && recentGuidSet.has(m.guid)),
          });
        } catch (err) {
          // Persist failed: the message is NOT stored and the cursor was NOT advanced (rolled back). Retry this row next
          // poll, bounded so a permanently failing row cannot wedge the bridge; after the cap, advance past it loudly.
          const tries = (persistRetries.get(msg.ROWID) ?? 0) + 1;
          if (tries < MAX_PERSIST_RETRIES) {
            persistRetries.set(msg.ROWID, tries);
            logger.error('Failed to persist inbound iMessage, will retry next poll', {
              rowid: msg.ROWID,
              attempt: tries,
              maxRetries: MAX_PERSIST_RETRIES,
              error: err instanceof Error ? err.message : String(err),
            });
            break; // do not advance; re-read this row on the next poll
          }
          logger.error('Giving up on inbound iMessage after bounded persist retries, advancing past it', {
            rowid: msg.ROWID,
            attemptsMade: tries,
            error: err instanceof Error ? err.message : String(err),
          });
          advancePastRow(msg.ROWID);
          continue;
        }

        if (inboundOutcome.outcome === 'command') {
          // Command fully handled (reply already texted inside the processor): advance past the row.
          rememberProcessedGuid(msg.guid); // dedup a later iCloud re-insert
          advancePastRow(msg.ROWID);
          continue;
        }

        // Dispatched: the processor already advanced imessage_last_rowid atomically; sync the in-memory cursor.
        rememberProcessedGuid(msg.guid); // dedup a later iCloud re-insert
        if (!fileAwaited) lastSeenRowId = msg.ROWID;
        deferredAttachmentRetries.delete(msg.ROWID);
        persistRetries.delete(msg.ROWID);
        woke ||= inboundOutcome.wakes;
        if (inboundOutcome.busyText !== null) {
          const owed = busyLines.get(sender) ?? { conversationId: inboundOutcome.conversationId, texts: [] };
          owed.texts.push(inboundOutcome.busyText);
          busyLines.set(sender, owed);
        }
      }
    } finally {
      for (const [lineSender, owed] of busyLines) {
        try {
          maybeSendBusyAck(getPrimaryAgentId(), lineSender, owed.conversationId, owed.texts);
        } catch (ackErr) {
          logger.warn('Busy-ack attempt failed (non-fatal)', {
            error: ackErr instanceof Error ? ackErr.message : String(ackErr),
          });
        }
      }
      // One wake for the whole pass, after its rows are stored: a burst of texts becomes a single turn.
      if (woke) {
        // Do NOT await the turn: the runtime serializes per agent and every row of the pass is already persisted.
        void getAgentRuntime().handleMessage(getPrimaryAgentId(), '').catch(err => {
          logger.error('Failed to process iMessage in runtime', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
      chatDb.close();
    }
  } catch (err) {
    // better-sqlite3 puts the error's class in `code`, not in the message.
    const msg = err instanceof Error ? err.message : String(err);
    (err as { code?: string }).code === 'SQLITE_CANTOPEN' ? noteMessagesRead(false, msg) : logger.error('iMessage polling error', { error: msg });
  } finally {
    resume?.();
    pollInFlight = false;
  }
}

// An empty saved list is the owner removing the last sender: nobody is heard. Missing or unreadable is not an explicit list.
const savedListIsExplicit = (raw: string | undefined) => { try { return Array.isArray(JSON.parse(raw ?? '')); } catch { return false; } };

export function startIMBridge(recipientId: string): void {
  if (pollTimer) {
    logger.warn('iMessage bridge already running');
    return;
  }

  // Say at BOOT whether the attachment sender is healthy, not at the first failed send in the middle of the night.
  checkImsgHealth();

  // Load approved senders from config; the legacy recipient is used only when the value is missing or unreadable.
  const db = getDb();
  const sendersRow = db.prepare("SELECT value FROM config WHERE key = 'imessage_approved_senders'").get() as { value: string } | undefined;
  approvedSenders = parseSafeSenders(sendersRow?.value ?? null);
  if (approvedSenders.length === 0 && !savedListIsExplicit(sendersRow?.value)) {
    approvedSenders = [{
      address: recipientId,
      name: recipientId,
      description: undefined,
      is_primary: true,
      sharing_level: 'open_book',
    }];
  }

  lastSeenRowId = loadLastSeenRowId();
  loadRecentGuids();

  logger.info('Starting iMessage bridge', { count: approvedSenders.length, lastSeenRowId });

  pollTimer = setInterval(() => {
    pollMessages().catch(err => {
      logger.error('iMessage poll cycle failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }, POLL_INTERVAL_MS);

  pollMessages().catch(() => {});
}

export function stopIMBridge(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
    approvedSenders = [];
    logger.info('iMessage bridge stopped');
  }
}

/** Re-reads imessage_approved_senders into the running bridge (a no-op when it is not running). */
export function reloadApprovedSenders(): void {
  if (!pollTimer) return;
  const db = getDb();
  const sendersRow = db.prepare("SELECT value FROM config WHERE key = 'imessage_approved_senders'").get() as { value: string } | undefined;
  const parsed = parseSafeSenders(sendersRow?.value ?? null);
  if (parsed.length === 0 && !savedListIsExplicit(sendersRow?.value)) {
    logger.warn('reloadApprovedSenders called but config key missing/unreadable - leaving in-memory list unchanged');
    return;
  }
  approvedSenders = parsed;
  logger.info('Reloaded approved senders from config', { count: approvedSenders.length });
}

// iMessage sending uses the `imsg` CLI (github.com/steipete/imsg), installed by the dojo installer, which handles
// text, files, phone normalization and service detection; AppleScript is the fallback for text only.

// The candidate list and the runnability probe live with the runner (`./imessage-run.ts`).

// AppleScript fallback for a text when imsg is missing or failed.
// Select the iMessage service POSITIONALLY, not via `1st service whose service type = iMessage`: that filtered
// reference throws AppleScript error -10002 ("Invalid key form") on macOS 26. Iterate `services` checking each
// type; if none reports iMessage, fall back to `item 1 of services`.
// The script is osascript's own `-e` argument (no shell line, so no shell quoting), run by the async runner and
// bound to the sending agent's Stop. Rejects on failure.
function sendViaAppleScript(recipient: string, text: string, opts: SendOpts): Promise<string> {
  const script = `
    tell application "Messages"
      set targetService to missing value
      repeat with s in services
        try
          if (service type of s) is iMessage then
            set targetService to s
            exit repeat
          end if
        end try
      end repeat
      if targetService is missing value then set targetService to item 1 of services
      set targetBuddy to buddy ${appleScriptString(recipient)} of targetService
      send ${appleScriptString(text, true)} to targetBuddy
    end tell
  `;
  return runMessagesProgram('osascript', ['-e', script], { timeout: 10000, agentId: opts.agentId });
}

// An AppleScript double-quoted literal: backslashes and double quotes escaped. Newlines can't
// appear inside a literal, so (for text) the literal is broken and joined with the linefeed constant.
const appleScriptString = (s: string, lines = false): string => {
  const escaped = s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${lines ? escaped.replace(/\n/g, '" & (ASCII character 10) & "') : escaped}"`;
};

/** Boot-time imsg probe: which copy can send, or why none can. */
export function checkImsgHealth(): void {
  const imsg = getImsgPath();
  if (imsg) { logger.info('imsg CLI healthy', { path: imsg }); return; }
  const present = IMSG_CANDIDATE_PATHS.some((p) => fs.existsSync(p));
  logger.warn(`imsg CLI ${present ? 'is installed but cannot send (its resource bundle or its send command is missing)' : 'not installed'}. `
    + 'Text goes through AppleScript; no file is sent until the start-up check has built imsg.');
}

/** What one send came to. `cut`: the owner's Stop ended it, and it may already have gone out. `timed-out`: the helper stopped answering, or Messages still holds the text, so it may already have gone out. */
export type SendResult = 'sent' | 'failed' | 'cut' | 'not-started' | 'timed-out';
export const STOP_DETAIL = {
  cut: "cut off by the owner's Stop (it may already have gone out)",
  // A send the standing Stop kept from starting certainly did not go out.
  'not-started': "not sent: the owner's Stop was already standing, so it never started",
} as const;
/** Was this send ended (or never begun) by the owner's Stop? Then nothing is retried another way. */
const byTheStop = (err: unknown): 'cut' | 'not-started' | null => (wasCutByTheStop(err) ? 'cut' : wasNeverStarted(err) ? 'not-started' : null);
const stopOrFail = (result: SendResult, failed: string): string => (result === 'cut' || result === 'not-started' ? STOP_DETAIL[result] : result === 'timed-out' ? 'the iMessage helper timed out; the text was not sent again (it may already have gone)' : failed);
/** How a send is TOLD, beside how the door RECORDS it: only a timed-out send is an unconfirmed one, so it alone
 *  leaves the "they did not get it" claim off; a Stop-cut text is still told as not gone. */
export const toldOutcome = (result: SendResult): ToldSendOutcome => (result === 'sent' || result === 'timed-out' ? result : 'failed');

// ONE SEND AT A TIME, IN THE ORDER ASKED: two owner notices seconds apart must not reach the phone out of order.
// Every exported send takes its turn here; a send made INSIDE a send (a part of a send with files) runs in its parent's
// turn. Async work started inside a send inherits that marker and would skip the queue; no send path does that.
const inASend = new AsyncLocalStorage<true>();
let sendsInFlight = 0;
let lastSend: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(send: () => Promise<T>): Promise<T> {
  if (inASend.getStore()) return send();
  const start = (): Promise<T> => inASend.run(true, send);
  const run = sendsInFlight === 0 ? start() : lastSend.then(start);
  sendsInFlight++;
  lastSend = run.then(() => { sendsInFlight--; }, () => { sendsInFlight--; });
  return run;
}
/** An agent's own send (the `imessage_send` tool) names the agent, and is bound to that agent's Stop.
 *  A platform send (an owner notice, the auto-route) names nobody and no Stop cuts it. */
export interface SendOpts { agentId?: string }

/** What the send came to: `sent` went; `timed-out` (the helper stopped answering, or Messages still holds the text) may already have gone and was not sent again; `cut`/`not-started` the owner's Stop ended; `failed` certainly did not go. */
export const sendIMessageText = (recipient: string, rawText: string, opts: SendOpts = {}): Promise<SendResult> => oneAtATime(async () => (await textDoor(recipient, rawText, opts)).result);

// Returns true only if the send succeeded, so imessage_send callers never report "sent" for a failure.
export async function sendIMessage(recipient: string, rawText: string, opts: SendOpts = {}): Promise<boolean> {
  return (await sendIMessageText(recipient, rawText, opts)) === 'sent';
}

async function textDoor(recipient: string, rawText: string, opts: SendOpts): Promise<{ result: SendResult; why?: string }> {
  const { result, why } = await sendIMessageInner(recipient, rawText, opts);
  // THE DOOR RECORDS: every iMessage the platform sends passes through here (auto-route, imessage_send, alerts,
  // busy-ack, first-run welcome, the healer's approval prompt, the A2A relay's owner hand-back); the ledger
  // outcome comes from what the transport actually returned.
  recordedId(recordAtDoor({
    outcome: result === 'sent' ? 'delivered' : 'failed',
    channel: 'imessage',
    tool: 'imessage-door',
    recipientId: recipient,
    detail: result === 'sent' ? null : why ?? stopOrFail(result, 'every iMessage path failed (imsg CLI and AppleScript)'),
  }), 'imessage: door crossing', { to: recipientKind(recipient), ok: result === 'sent' });
  return { result, why };
}

// What Messages made of a send once it had the row: the short wait while the row is still pending, then the result
// and the reason the answer tells; each path brings its own verdict.
async function verdictAfterSend(ask: () => MessagesVerdict): Promise<{ result: SendResult; why?: string }> {
  let verdict = ask();
  for (let asked = 0; verdict.state === 'pending' && asked < 3; asked++) {
    await new Promise<void>((wake) => setTimeout(wake, 1000)); // a second for Messages to decide on the row
    verdict = ask();
  }
  if (verdict.state === 'failed' || verdict.state === 'pending') {
    // A row Messages still holds may yet go on a slow network: timed-out ("may already have gone"), not failed ("certainly did not").
    const { result, why }: { result: SendResult; why: string } = verdict.state === 'failed'
      ? { result: 'failed', why: `Messages did not send it (error ${verdict.error})` }
      : { result: 'timed-out', why: 'Messages still holds it; it may yet go' };
    logger.warn('Messages did not send it', { why }); // no address, no text: just the fact and its code
    return { result, why };
  }
  // `sent` and `unknown` both stand as sent: an unreadable database must never turn a good send into a failure.
  return { result: 'sent' };
}

async function sendIMessageInner(recipient: string, rawText: string, opts: SendOpts): Promise<{ result: SendResult; why?: string }> {
  // Sanitize on ALL iMessage paths: strip markdown, literal \n and excess whitespace.
  const text = sanitizeForIMessage(rawText);

  try {
    const sinceMs = Date.now(); // the row dated after this has the last word: an earlier try that failed cannot
    const imsg = getImsgPath();
    let via: 'imsg' | 'applescript' = 'applescript';
    if (imsg) {
      try {
        // The text is a raw argument (argv, never a shell line): a shell would expand $100 into
        // a variable ("00") and pass JSON-escaped \n sequences literally instead of as newlines.
        // One retry rule for the whole text path (three tries, a minute's wait, a look into Messages between them).
        await runImsgSend(
          opts.agentId,
          () => runMessagesProgram(imsg, ['send', '--to', recipient, '--text', text, '--service', 'imessage'], { timeout: 15000, agentId: opts.agentId }),
          // Words Messages still holds are not handed over again: the verdict below says they are still held.
          (sinceMs) => ['sent', 'pending'].includes(messagesVerdictSince(recipient, rawText, sinceMs, true).state),
        );
        via = 'imsg';
      } catch (imsgErr) {
        // A Stop is not a broken imsg, and a timed-out text may already have handed itself to Messages: neither is retried another way.
        if (byTheStop(imsgErr) || timedOut(imsgErr)) throw imsgErr;
        // imsg is present but FAILED (e.g. a raw binary crashes with SIGTRAP when its PhoneNumberKit bundle did not
        // ship alongside): text does not need imsg, so fall back to AppleScript instead of dropping the message.
        logger.warn('imsg send failed, falling back to AppleScript', {
          to: recipientKind(recipient),
          error: imsgErr instanceof Error ? imsgErr.message : String(imsgErr),
        });
        await sendViaAppleScript(recipient, text, opts);
        via = 'applescript';
      }
    } else {
      await sendViaAppleScript(recipient, text, opts);
    }

    // The program leaves 0 when the words REACHED Messages, not when they went; the row Messages wrote says what it did.
    const verdict = await verdictAfterSend(() => messagesVerdictSince(recipient, rawText, sinceMs));
    if (verdict.result !== 'sent') return verdict;
    logger.info('iMessage sent', { to: recipientKind(recipient), textLength: text.length, via });
    return { result: 'sent' };
  } catch (err) {
    const stopped = byTheStop(err);
    if (stopped) { logger.info('iMessage send ended by the owner\'s Stop', { to: recipientKind(recipient), stopped }); return { result: stopped }; }
    logger.error('Failed to send iMessage', {
      error: err instanceof Error ? err.message : String(err),
      to: recipientKind(recipient),
    });
    // A timed-out helper may already have handed the text to Messages, so the send is not a plain failure.
    return { result: timedOut(err) ? 'timed-out' : 'failed' };
  }
}

/** iMessage tops out near 100MB per file: a larger one is refused before any send rather than left to time out. */
export const MAX_IMESSAGE_FILE_BYTES = 100 * 1024 * 1024;

/** Why a file cannot go by iMessage at all, checked before any send; null when it can be tried. */
export function iMessageFileRefusal(filePath: string): string | null {
  const size = fs.statSync(filePath, { throwIfNoEntry: false })?.size;
  return size === undefined ? 'not found' : size > MAX_IMESSAGE_FILE_BYTES ? 'over 100 MB' : null;
}

/** One file send, and why it did not go when imsg could not send it; `timed-out` is a file Messages still holds. */
interface FileSend { result: SendResult; why?: string }
/** The why of a file Messages holds but has not sent: it may yet go, so it is neither delivered nor sent again. */
export const STILL_UPLOADING = 'handed to Messages and still uploading, not delivered yet (do not send it again)';
/** Why no file can go: the start-up check's own words when it could not install imsg, else that it repairs it. */
const noHelper = (): string => toldWords('dep:imsg') || 'no iMessage helper (imsg) that can send files is installed; the Dojo repairs it at start-up';

/** Sends one file by imsg; null when it went, else why it did not (or has not yet). */
export async function sendIMessageWithAttachment(recipient: string, filePath: string, opts: SendOpts = {}): Promise<string | null> {
  const { result, why } = await oneAtATime(() => attachmentDoor(recipient, filePath, opts));
  return result === 'sent' ? null : why ?? (result === 'cut' || result === 'not-started' ? STOP_DETAIL[result] : 'Messages could not send it');
}

function attachmentDoor(recipient: string, filePath: string, opts: SendOpts): Promise<FileSend> {
  // The attachment sends are doors too: each opens a scope when the caller declared none, so one file send is ONE row.
  return withOutboundAsyncIfAbsent(
    { agentId: PLATFORM_SENDER, tool: 'imessage-attachment-door', channel: 'imessage', recipientId: recipient },
    async () => {
      const sent = await sendIMessageWithAttachmentInner(recipient, filePath, opts);
      const { result } = sent;
      const file = `attachment ${path.basename(filePath)}`;
      recordedId(recordAtDoor({
        outcome: result === 'sent' ? 'delivered' : 'failed',
        channel: 'imessage',
        tool: 'imessage-attachment-door',
        recipientId: recipient,
        detail: result === 'sent' ? file
          : result === 'failed' ? `${file} not sent${sent.why ? `: ${sent.why}` : ''}`
          : result === 'timed-out' ? `${file} ${STILL_UPLOADING}`
          : `${file} ${STOP_DETAIL[result]}`,
      }), 'imessage: attachment door crossing', { to: recipientKind(recipient), ok: result === 'sent' });
      return sent;
    },
  );
}

async function sendIMessageWithAttachmentInner(recipient: string, filePath: string, opts: SendOpts): Promise<FileSend> {
  // Safe-sender revalidation: a sender removed from the allowlist mid-conversation must not still receive FILES
  // while their text reply is refused, as the reply sender's approved-list check does.
  if (!findSafeSenderByAddress(getSafeSenders(), recipient)) {
    logger.warn('Attachment send suppressed: recipient not on safe-sender list');
    return { result: 'failed' };
  }
  // A file goes only by imsg: the plain Messages script does not deliver one.
  const imsg = getImsgPath();
  if (!imsg) {
    logger.warn('iMessage attachment not sent: no imsg that can send', { to: recipientKind(recipient), filePath });
    return { result: 'failed', why: noHelper() };
  }
  try {
    const sinceMs = Date.now(); // the row dated after this has the last word: an earlier try that failed cannot
    // Files take the same one retry rule as text: three tries, a minute's wait, and a look for the file in Messages between them.
    await runImsgSend(
      opts.agentId,
      () => runMessagesProgram(imsg, ['send', '--to', recipient, '--file', filePath, '--service', 'imessage'], { timeout: 30000, agentId: opts.agentId }),
      (sinceMs) => fileInMessagesSince(recipient, filePath, sinceMs),
    );
    // The row Messages wrote for this file says what it did. A row still pending after the short wait is a large
    // file that may still be uploading: not delivered, and not handed over a second time, which would send it twice.
    const verdict = await verdictAfterSend(() => fileVerdictSince(recipient, filePath, sinceMs));
    if (verdict.result === 'failed') return { result: 'failed', why: verdict.why };
    if (verdict.result === 'timed-out') return { result: 'timed-out', why: STILL_UPLOADING };
    logger.info('iMessage attachment sent', { to: recipientKind(recipient), filePath, via: 'imsg' });
    return { result: 'sent' };
  } catch (err) {
    const stopped = byTheStop(err);
    if (stopped) return { result: stopped };
    const message = err instanceof Error ? err.message : String(err);
    logger.error('iMessage attachment send failed', { error: message.slice(0, 300), to: recipientKind(recipient), filePath });
    return { result: 'failed', why: `the imsg helper failed: ${message.split('\n')[0].slice(0, 200)}` };
  }
}

/** What a text with files came to; `fileWhy` is why a file that is not held did not go, `textWhy` why the words did not
 *  (the whole send, when the owner's Stop dropped it before its turn),
 *  `textTimedOut` that the text's helper stopped answering, so the text may already have gone and was not sent a second way;
 *  `heldFiles` those of `failedFiles` that Messages is still uploading. */
export interface AttachmentsSent { ok: boolean; sentFiles: string[]; failedFiles: string[]; heldFiles: string[]; textSent: boolean; textTimedOut: boolean; fileWhy: string | null; textWhy: string | null }

/** The agent's own send of a text with files: one door, so one row with the one verdict of `sendWordsThenFiles`. */
export function sendIMessageWithAttachments(
  recipient: string,
  text: string,
  filePaths: readonly string[],
  opts: SendOpts = {},
): Promise<AttachmentsSent> {
  // The Stop is watched from the ask, not from the send's turn: a run can end and lower its flag while the send waits.
  const wait = opts.agentId ? untilUserStop(opts.agentId) : null;
  let halted = wait?.already ?? false;
  void wait?.stopped.then(() => { halted = true; });
  return oneAtATime(() => withOutboundAsyncIfAbsent(
    { agentId: PLATFORM_SENDER, tool: 'imessage-attachment-door', channel: 'imessage', recipientId: recipient },
    async () => {
      if (halted) {
        const why = STOP_DETAIL['not-started'];
        recordedId(recordAtDoor({ outcome: 'failed', channel: 'imessage', tool: 'imessage-attachment-door', recipientId: recipient, detail: why }), 'imessage: send dropped by Stop', { to: recipientKind(recipient) });
        return { ok: false, sentFiles: [], failedFiles: [...filePaths], heldFiles: [], textSent: false, textTimedOut: false, fileWhy: null, textWhy: why };
      }
      const adopted = { id: uuidv4(), agentId: opts.agentId ?? PLATFORM_SENDER, channel: 'imessage' as const };
      // The text's own result, read apart from the send's one verdict: a helper that stopped answering may already
      // have handed the text to Messages, and the caller must be told that rather than "nothing went out".
      let textTimedOut = false;
      let textWhy: string | null = null;
      const words = text.trim() || filePaths.length === 0 ? async () => {
        // The door is asked directly, inside this send's own turn: its reason belongs in the answer, not only in the ledger.
        const came = await textDoor(recipient, text, opts);
        textTimedOut = came.result === 'timed-out';
        textWhy = came.result === 'failed' ? came.why ?? null : null;
        return { ok: came.result === 'sent' };
      } : null;
      const sent = await (await import('../agent/v2/channel-sender.js')).sendWordsThenFiles(adopted, recipient, filePaths, words, { ...opts, stopped: () => halted });
      const failedFiles = sent.words?.delivered === false ? [...filePaths] : sent.missed.map((m) => m.file);
      recordedId(recordAtDoor({
        outcome: sent.delivered ? 'delivered' : 'failed', channel: 'imessage', tool: 'imessage-attachment-door', recipientId: recipient,
        detail: [sent.words?.detail, ...sent.missed.map((m) => `attachment ${path.basename(m.file)} ${m.why === STILL_UPLOADING ? '' : 'not sent: '}${m.why}`)].filter(Boolean).join('; ') || null,
      }), 'imessage: send with files', { to: recipientKind(recipient), ok: sent.delivered });
      return {
        ok: sent.delivered && failedFiles.length === 0, sentFiles: filePaths.filter((f) => !failedFiles.includes(f)), failedFiles,
        heldFiles: sent.missed.filter((m) => m.why === STILL_UPLOADING).map((m) => m.file),
        textSent: sent.words?.delivered === true, textTimedOut, fileWhy: sent.missed.filter((m) => m.why !== STILL_UPLOADING).at(-1)?.why ?? null, textWhy,
      };
    },
  )).finally(() => wait?.dispose());
}


/** The full safe-sender records (from config when the bridge is not running), parsed by parseSafeSenders. */
export function getSafeSenders(): SafeSender[] {
  if (approvedSenders.length > 0) return approvedSenders.map(s => ({ ...s }));
  try {
    const db = getDb();
    const row = db.prepare("SELECT value FROM config WHERE key = 'imessage_approved_senders'").get() as { value: string } | undefined;
    return parseSafeSenders(row?.value ?? null);
  } catch {
    return [];
  }
}

/** Where owner notices go: the owner on iMessage, by the one rule in `./safe-senders.ts`. */
export function getDefaultSender(): string | null {
  return ownerIMessageRecord(getSafeSenders())?.address ?? null;
}

/** The address the bridge starts for: the owner on iMessage, else the old recipient setting. */
export function bridgeOwnerAddress(): string | null {
  const legacy = getDb().prepare("SELECT value FROM config WHERE key = 'imessage_recipient'").get() as { value: string } | undefined;
  return getDefaultSender() ?? (legacy?.value || null);
}

/** A WARN `owner-notice` entry records why a text did not reach the phone (Vitals log view). */
const ownerNoticeLog = createLogger('owner-notice');

/**
 * THE OWNER'S PHONE DOOR, where the PLATFORM, not an agent, texts the owner. `critical` (prefixed "[CRITICAL]") and
 * `notice` go to the phone; `warning` and `info` do not. Its dashboard card is the caller's, through the one writer
 * (`healer/owner-notices.ts tellOwner`). The texts are exactly these kinds (offline, back online and a failed
 * integrity check are the watchdog's); a text outside the set does not type-check and is refused here.
 */
export const PLATFORM_TEXT_KINDS = ['budget', 'broken-agent', 'mac-critical', 'remote-address'] as const;
export type PlatformTextKind = typeof PLATFORM_TEXT_KINDS[number];

export async function sendAlert(message: string, urgency: 'info' | 'warning' | 'critical' | 'notice', opts: { kind: PlatformTextKind; agentId?: string }): Promise<void> {
  try {
    if (!(PLATFORM_TEXT_KINDS as readonly string[]).includes(opts.kind)) {
      logger.warn('Alert refused: not one of the owner\'s platform texts', { kind: opts.kind });
      return;
    }
    const scrubbed = scrubTechnicalDetail(message);

    if (urgency !== 'critical' && urgency !== 'notice') {
      logger.info('Alert suppressed from iMessage (non-critical/non-notice)', {
        urgency,
        message: scrubbed.slice(0, 200),
      });
      return;
    }

    const fullMessage = dojoVoice(urgency === 'critical' ? `[CRITICAL] ${scrubbed}` : scrubbed);   // "Dojo:" first; the card keeps the bare words
    logger.info(`Sending ${urgency} alert to iMessage`, { message: scrubbed.slice(0, 200) });

    const recipient = getDefaultSender();
    // An alert reaches a real person's phone: it is a PLATFORM outbound, not an agent's, so the door opens its OWN
    // scope (never the `IfAbsent` form, which would fold a notice fired inside an agent's send into that send's row).
    const sent: ToldSendOutcome = recipient === null ? 'failed' : await withOutboundAsync(
      { agentId: PLATFORM_SENDER, tool: 'alert', channel: 'imessage', recipientId: recipient },
      async () => tellAgentOwnerAlertSent(opts.agentId, fullMessage, toldOutcome(await sendIMessageText(recipient, fullMessage))),   // the agent is told what went out
    );
    if (sent !== 'sent') ownerNoticeLog.warn(scrubbed, { urgency, phone: recipient ? 'the phone send failed' : 'no phone channel set up' });
  } catch (err) {
    logger.error('Failed to send alert', {
      error: err instanceof Error ? err.message : String(err),
      urgency,
    });
  }
}

/** iMessage is switched on unless the owner switched it off in Settings (`imessage_enabled` is 'false'). The Dojo's own alerts do not ask it. */
export function isIMessageSwitchedOn(): boolean {
  try {
    return (getDb().prepare("SELECT value FROM config WHERE key = 'imessage_enabled'").get() as { value: string } | undefined)?.value !== 'false';
  } catch {
    return true;
  }
}

export function isIMBridgeRunning(): boolean {
  return pollTimer !== null;
}

export function getIMBridgeStatus(): {
  running: boolean;
  enabled: boolean;
  connected: boolean;
  approvedSenders: string[];
  safeSenders: SafeSender[];
  lastSeenRowId: number | null;
} {
  const running = pollTimer !== null;
  const records = getSafeSenders();
  const hasSenders = records.length > 0;
  return {
    running,
    enabled: hasSenders || running,
    connected: running && messagesReadNow() !== false,
    approvedSenders: records.map(s => s.address),
    safeSenders: records,
    lastSeenRowId,
  };
}
