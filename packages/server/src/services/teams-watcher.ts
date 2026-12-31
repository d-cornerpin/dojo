// Teams watcher: polls for new incoming Teams messages and notifies the primary agent every 15 seconds.
//   - Every agent account with Teams is read in turn, each with its own saved places and health.
//   - Fetch the chat list with each chat's newest message time, read only chats newer than their saved cursor
//     (one config row per account) and filter by timestamp client-side (Graph delta queries are NOT
//     supported for chatMessage).
//   - A chat's member list is fetched when a sender is not in it yet, with no $select: userId lives on the derived
//     aadUserConversationMember type, not the base conversationMember type.

import { v4 as uuidv4 } from 'uuid';
import { resolveOrCreateConversation } from '../memory/conversations.js';
import { getDb } from '../db/connection.js';
import { setConfigValue } from '../config/config-value.js';
import { recordInboundMeta } from '../agent/v2/inbound-channel.js';
import { insertInboundMessageIfAbsent } from '../work/ask-title.js';
import { isSenderAuthorized } from '../agent/v2/channel-auth.js';
import { senderWakes } from './channel-safe-senders.js';
import { isTeamsSenderOwner } from './owner-on.js';
import { createLogger } from '../logger.js';
import { broadcast } from '../gateway/ws.js';
import { getPrimaryAgentId } from '../config/platform.js';
import { getAgentRuntime } from '../agent/runtime.js';
import { msGraphRead } from '../microsoft/client.js';
import { readAllPages, teamsMessageText } from '../microsoft/graph-pages.js';
import { teamsInboundContent } from '../tools/inbound-fences.js';
import { listMicrosoftAccountViews, type MicrosoftAccountView } from '../microsoft/auth.js';
import { type WatcherStatus, type RecentNotification, pushRecent, maybeAlertOnFailure, maybeAlertOnRecovery, normalizeError, watcherFailingOnRecord } from './watcher-status.js';

const logger = createLogger('teams-watcher');

// ── Status state ──
const status: WatcherStatus = {
  name: 'teams',
  running: false,
  enabled: false,
  connected: false,
  pollIntervalMs: 15_000, // overwritten below from POLL_INTERVAL_MS
  lastPollAt: null,
  lastPollOk: null,
  lastPollError: null,
  consecutiveFailures: 0,
  firstFailureAt: null,
  lastCheckedAt: null,
  totalPolls: 0,
  totalNotifications: 0,
  lastNotifiedAt: null,
  recentNotifications: [],
};

/** The agent's accounts, the first one first. */
const agentAccounts = (): MicrosoftAccountView[] => listMicrosoftAccountViews().filter((a) => a.kind === 'agent');
// A personal Microsoft account has no Teams.
const hasTeams = (a: MicrosoftAccountView): boolean => a.services.teams && a.accountType !== 'msa';

export function getTeamsWatcherStatus(): WatcherStatus {
  const accounts = agentAccounts();
  status.enabled = accounts.some((a) => a.enabled && hasTeams(a));
  status.connected = accounts.some((a) => a.connected);
  status.running = pollTimer !== null;
  return { ...status, recentNotifications: [...status.recentNotifications] };
}

function recordPollSuccess(account: MicrosoftAccountView, w: Watched): void {
  Object.assign(w, { error: null, consecutiveFailures: 0, firstFailureAt: null });
  if (w.alreadyAlerted || watcherFailingOnRecord('teams', w.card)) {
    logger.info('Teams watcher recovered: sending recovery alert', { accountId: account.id });
    w.alreadyAlerted = maybeAlertOnRecovery({
      name: 'teams', accountId: w.card, accountEmail: account.email, alreadyAlerted: w.alreadyAlerted, totalNotificationsSinceFailure: w.notificationsSinceFailureAlert,
    });
    w.notificationsSinceFailureAlert = 0;
  }
}

function recordPollFailure(account: MicrosoftAccountView, w: Watched, rawMsg: string): void {
  w.error = normalizeError(rawMsg);
  w.consecutiveFailures++;
  w.firstFailureAt ??= new Date().toISOString();
  w.alreadyAlerted = maybeAlertOnFailure({
    name: 'teams',
    accountId: w.card,
    accountEmail: account.email,
    consecutiveFailures: w.consecutiveFailures,
    firstFailureAt: w.firstFailureAt,
    alreadyAlerted: w.alreadyAlerted,
  });
}

/** The one health shown: failed when any account failed, and with more than one account it says which. */
function showRound(round: Array<{ account: MicrosoftAccountView; w: Watched }>): void {
  const failing = round.filter((r) => r.w.error !== null);
  status.lastPollAt = new Date().toISOString();
  status.lastPollOk = failing.length === 0;
  status.lastPollError = failing.map((r) => (round.length > 1 ? `${r.account.email}: ${r.w.error}` : r.w.error)).join('; ') || null;
  status.consecutiveFailures = Math.max(...round.map((r) => r.w.consecutiveFailures));
  status.firstFailureAt = round.flatMap((r) => r.w.firstFailureAt ?? []).sort()[0] ?? null;
}

function recordPollSkip(reason: string): void {
  status.lastPollAt = new Date().toISOString();
  status.lastPollOk = null;
  status.lastPollError = reason;
}

function recordNotification(n: RecentNotification): void {
  status.totalNotifications++;
  status.lastNotifiedAt = n.at;
  status.recentNotifications = pushRecent(status.recentNotifications, n);
}

let pollTimer: ReturnType<typeof setInterval> | null = null;
let polling = false;   // one poll at a time: a slow one is not joined by the next tick
let lastRoundAt = new Date().toISOString();

// One saved time per chat (its newest message handled) and the start of the last poll that read every moved chat,
// the baseline for a chat not seen yet. Kept in a config row, so a message sent while the Dojo restarts is read after it.
const CURSORS_KEY = 'teams_chat_cursors';
interface TeamsCursors { since: string; chats: Record<string, string> }

// What is kept for each watched account. The agent's first account has the unsuffixed saved-place row and the card
// name `teams`; every other account's carry its id.
interface Watched {
  key: string;
  card: string;
  ownUserId: string | null;
  cursors: TeamsCursors;
  error: string | null;
  consecutiveFailures: number;
  firstFailureAt: string | null;
  alreadyAlerted: boolean;
  notificationsSinceFailureAlert: number;
}
const watched = new Map<string, Watched>();

function loadCursors(key: string): TeamsCursors | null {
  try {
    const row = getDb().prepare('SELECT value FROM config WHERE key = ?').get(key) as { value: string } | undefined;
    const c = row ? JSON.parse(row.value) as Partial<TeamsCursors> : null;
    return c && typeof c.since === 'string' && c.chats && typeof c.chats === 'object' ? { since: c.since, chats: c.chats } : null;
  } catch { return null; }
}

// userId → email, filled from chat member lists
const userEmails = new Map<string, string>();

const POLL_INTERVAL_MS = 15_000;
const TEAMS_BODY_MAX = 4_000;   // a longer message is cut here and says so

// ── Own user ID ──

async function getOwnUserId(accountId: string): Promise<string | null> {
  const result = await msGraphRead('me?$select=id', 'system', 'Teams Watcher', 'teams_watcher_me', {}, accountId);
  if (!result.ok) return null;
  const me = result.data as { id?: string };
  return me?.id ?? null;
}

// ── Fetch chat members to build userId → email map ──
// No $select: userId and email are on the derived aadUserConversationMember type, so base-field $select rejects them.

/** False when the member list could not be read. */
async function fetchChatMembers(chatId: string, accountId: string): Promise<boolean> {
  const result = await msGraphRead(
    `chats/${encodeURIComponent(chatId)}/members`,
    'system', 'Teams Watcher', 'teams_watcher_members', { chatId }, accountId,
  );
  const data = result.ok ? result.data as { value?: Array<{ userId?: string; email?: string }> } : null;
  if (!data?.value) return false;

  for (const member of data.value) {
    if (member.userId && member.email) {
      userEmails.set(member.userId, member.email);
    }
  }
  return true;
}

type ChatMessage = {
  id: string;
  createdDateTime: string;
  from?: { user?: { id?: string; displayName?: string; tenantId?: string } };
  body?: { content: string; contentType: string };
  messageType?: string;
  attachments?: Array<{ name?: string | null }>;
};

/** Everything in a chat since `lastSeenAt`, oldest first, with its senders' addresses looked up. */
async function readChatSince(chatId: string, lastSeenAt: string, accountId: string): Promise<{ ok: true; messages: ChatMessage[] } | { ok: false; error: string }> {
  // Pages come newest first and are read until one reaches what was already handled.
  const read = await readAllPages<ChatMessage>(
    `chats/${encodeURIComponent(chatId)}/messages?$top=50&$orderby=createdDateTime desc`,
    'system', 'Teams Watcher', 'teams_watcher_messages', { chatId }, accountId, undefined,
    (got) => got.some((m) => m.createdDateTime <= lastSeenAt),
  );
  if (!read.ok) return read;
  const messages = read.value.filter((m) => m.createdDateTime > lastSeenAt).reverse();
  const unknown = messages.some((m) => m.from?.user?.id && !userEmails.has(m.from.user.id));
  if (unknown && !(await fetchChatMembers(chatId, accountId))) return { ok: false, error: 'Could not read the chat member list' };
  return { ok: true, messages };
}

// ── Main poll ──

async function pollForNewMessages(): Promise<void> {
  status.totalPolls++;
  const previousRoundAt = lastRoundAt;
  lastRoundAt = new Date().toISOString();
  const accounts = agentAccounts();
  const round: Array<{ account: MicrosoftAccountView; w: Watched }> = [];
  for (const [i, account] of accounts.entries()) {
    const key = i === 0 ? CURSORS_KEY : `${CURSORS_KEY}_${account.id}`;
    // A disconnect leaves no mailbox, and Teams switched off is not a gap to answer later: both drop the saved
    // places, so the next read starts from now.
    if (!account.services.teams || (!account.connected && !account.email)) {
      watched.delete(account.id);
      getDb().prepare('DELETE FROM config WHERE key = ?').run(key);
      continue;
    }
    if (!hasTeams(account)) continue;
    let w = watched.get(account.id);
    if (!w) {
      w = {
        key, card: i === 0 ? 'teams' : account.id, ownUserId: null,
        cursors: loadCursors(key) ?? { since: previousRoundAt, chats: {} },
        error: null, consecutiveFailures: 0, firstFailureAt: null, alreadyAlerted: false, notificationsSinceFailureAlert: 0,
      };
      watched.set(account.id, w);
    }
    if (account.enabled && account.connected) round.push({ account, w });
  }
  if (round.length === 0) {
    recordPollSkip(!accounts.some((a) => a.enabled) ? 'Microsoft integration disabled in Settings'
      : !accounts.some((a) => a.connected) ? 'Microsoft not connected, re-auth in Settings'
      : 'Teams service disabled in Settings → Channels (the Microsoft cards)');
    return;
  }

  // Every account's own id is known before any chat is read: in a chat two of them are in, what one of them said is
  // the agent's own message to the other. The id is on the account's record from its sign-in, so a signed-out account's
  // is known too; only an account without one is asked.
  const myIds = new Set(accounts.flatMap((a) => (a.email && a.graphUserId) || []));
  for (const { account, w } of round) {
    try {
      w.ownUserId = account.graphUserId ?? w.ownUserId ?? await getOwnUserId(account.id);
    } catch (err) {
      logger.warn('Teams watcher: own user ID lookup failed', { accountId: account.id, error: err instanceof Error ? err.message : String(err) });
    }
    if (w.ownUserId) myIds.add(w.ownUserId);
    else {
      logger.warn('Teams watcher: could not determine own user ID, skipping the account', { accountId: account.id });
      recordPollFailure(account, w, 'Could not determine own user ID');
    }
  }

  const notifiedKey = 'teams_notified_ids';
  let notifiedIds: Set<string>;
  try {
    const row = getDb().prepare('SELECT value FROM config WHERE key = ?').get(notifiedKey) as { value: string } | undefined;
    notifiedIds = new Set(row?.value ? JSON.parse(row.value) : []);
  } catch {
    notifiedIds = new Set();
  }

  let totalNewCount = 0;
  let wakeCount = 0;
  for (const { account, w } of round) {
    if (!w.ownUserId) continue;
    const got = await pollAccount(account, w, myIds, notifiedIds);
    totalNewCount += got.stored;
    wakeCount += got.woken;
  }

  if (totalNewCount > 0) {
    // Persist notified IDs (last 200)
    const recentIds = [...notifiedIds].slice(-200);
    setConfigValue(notifiedKey, JSON.stringify(recentIds));
  }

  // Wake the agent once for the new messages from him or approved senders; the rest wait for its next turn.
  if (wakeCount > 0) {
    const summary = wakeCount === 1
      ? '[SOURCE: TEAMS MESSAGE] New Teams message. Details above: act on it as the framing there indicates.'
      : `[SOURCE: TEAMS MESSAGE] ${wakeCount} new Teams messages. Details above: act on each as the framing there indicates.`;
    getAgentRuntime().handleMessage(getPrimaryAgentId(), summary).catch(err => {
      logger.error('Failed to trigger runtime for Teams notification', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  showRound(round);
}

/** One account's chats: stores what is new and returns how many messages were stored and how many of them wake. */
async function pollAccount(account: MicrosoftAccountView, w: Watched, myIds: Set<string>, notifiedIds: Set<string>): Promise<{ stored: number; woken: number }> {
  const accountId = account.id;
  const cursors = w.cursors;
  let totalNewCount = 0;
  let wakeCount = 0;
  try {
    const pollStartIso = new Date().toISOString();

    // Step 1: Get the chats, newest activity first, each with the time of its newest message, page by page until one
    // is older than what was handled.
    const chats = await readAllPages<{ id: string; topic: string | null; chatType: string; lastMessagePreview?: { createdDateTime?: string } | null }>(
      'me/chats?$top=50&$expand=lastMessagePreview&$orderby=lastMessagePreview/createdDateTime desc',
      'system', 'Teams Watcher', 'teams_watcher_list_chats', {}, accountId, undefined,
      (got) => got.some((c) => !!c.lastMessagePreview?.createdDateTime && c.lastMessagePreview.createdDateTime <= cursors.since),
    );
    if (!chats.ok) {
      logger.warn('Teams watcher: chat list error', { accountId: account.id, error: chats.error });
      recordPollFailure(account, w, chats.error);
      return { stored: 0, woken: 0 };
    }

    const primaryId = getPrimaryAgentId();

    // Only chats whose newest message is newer than what was handled are read; a chat with no preview is read.
    const moved = chats.value.filter((chat) => {
      const newest = chat.lastMessagePreview?.createdDateTime;
      return !newest || newest > (cursors.chats[chat.id] ?? cursors.since);
    });

    const chatResults = await Promise.all(
      moved.map(async (chat) => {
        // A chat seen for the first time keeps the current baseline, so a failed read is tried again from it.
        const lastSeenAt = cursors.chats[chat.id] ?? cursors.since;
        return { chat, lastSeenAt, read: await readChatSince(chat.id, lastSeenAt, accountId) };
      }),
    );
    let readError = '';
    let unread = 0;

    for (const { chat, lastSeenAt, read } of chatResults) {
      cursors.chats[chat.id] = lastSeenAt;
      if (!read.ok) {
        logger.warn('Teams watcher: chat could not be read', { chatId: chat.id, error: read.error });
        readError = read.error;
        unread++;
        continue;
      }

      let newestMessageAt = lastSeenAt;

      for (const msg of read.messages) {
        if (myIds.has(msg.from?.user?.id ?? '')) continue;        // own message
        if (msg.messageType && msg.messageType !== 'message') continue; // system events
        if (notifiedIds.has(msg.id)) continue;                    // deduplicate

        // Track newest message timestamp to advance the window
        if (msg.createdDateTime > newestMessageAt) {
          newestMessageAt = msg.createdDateTime;
        }

        const senderId = msg.from?.user?.id ?? '';
        const senderName = msg.from?.user?.displayName ?? 'Someone';
        const senderEmail = senderId ? (userEmails.get(senderId) ?? null) : null;
        const senderLabel = senderEmail ? `${senderName} (${senderEmail})` : senderName;

        let body = teamsMessageText(msg.body);
        // A long message says where it was cut, and attached files are named, so the agent knows what it has not seen.
        if (body.length > TEAMS_BODY_MAX) body = `${body.slice(0, TEAMS_BODY_MAX)}\n[The message is longer than 4,000 characters and was cut here.]`;
        const files = (msg.attachments ?? []).map((a) => a.name).filter((n): n is string => !!n);
        if (files.length > 0) body += `\n[Attached files: ${files.join(', ')}]`;

        // The owner and the people on the Teams approved list wake the agent; anyone else waits for its next turn.
        const wakes = senderWakes('teams', null, senderEmail ?? '');
        const content = teamsInboundContent({ senderEmail, senderName, chatTopic: chat.topic ?? null, chatType: chat.chatType, time: msg.createdDateTime, body, chatId: chat.id, account: account.email, replyInGroup: wakes && chat.chatType !== 'oneOnOne' });

        const msgId = uuidv4();
        // Conversation identity is the Teams chat id.
        const conversationId = resolveOrCreateConversation(primaryId, {
          channel: 'teams', provider: 'teams', counterpartyId: senderEmail ?? senderName ?? null,
          counterpartyName: senderName ?? null, threadRoot: chat.id ?? null,
        });
        // Structured routing metadata. Teams is an agent-kind channel, so the shared auth check applies the
        // agent-kind gate: an unknown sender is authorized:false and read as a notification, not auto-replied.
        // Anything that is NOT a 1:1 is classified 'group' (Graph 'meeting' chats included), so a multi-party
        // message is authorized:false: deriveOrigin classifies it as a non-auto-reply notice and
        // getWaitingHumanConversations does not make it a mandatory waiting turn. It still reaches the model
        // via the EVENTS lane, and the agent may reply into the group with an explicit teams_send_message.
        const isDm = chat.chatType === 'oneOnOne';
        const authorized = isDm && isSenderAuthorized('teams', senderEmail, 'agent');
        const inboundMetaObj = {
          channel: 'teams' as const,
          accountKind: 'agent' as const,
          authorized,
          relation: (isDm && isTeamsSenderOwner(msg.from?.user?.id, msg.from?.user?.tenantId) ? 'owner' : authorized ? 'known_contact' : 'third_party') as 'owner' | 'known_contact' | 'third_party',
          sender: senderEmail,
          senderName,   // the badge's name; the model reads it inside the fence only
          chatId: chat.id,
          chatType: (isDm ? 'dm' : 'group') as 'dm' | 'group',
          recipientAddress: senderEmail ?? undefined,
          teamsAccount: account.email ?? undefined,   // the reply leaves from the account the message came to
        };
        // Channel, sender and the group/DM auth verdict are stamped in the write from this watcher's own meta,
        // never re-derived; `insertInboundMessageIfAbsent` keeps the external_message_id de-duplication.
        const stored = insertInboundMessageIfAbsent({
          id: msgId,
          agentId: primaryId,
          role: 'user',
          content,
          conversationId,
          externalMessageId: (msg as { id?: string | null }).id ?? null,
          channel: inboundMetaObj.channel,
          senderId: inboundMetaObj.sender,
          authorized: inboundMetaObj.authorized,
        });
        if (stored === null) continue;   // already stored: another account is in this chat too
        recordInboundMeta(msgId, inboundMetaObj);

        broadcast({
          type: 'chat:message',
          agentId: primaryId,
          message: {
            id: msgId,
            agentId: primaryId,
            role: 'user' as const,
            content,
            // The same structured inbound_meta and conversation binding as the DB row, so ws.ts
            // stampChatMessageOrigin derives identical attribution live and on refetch. Load-bearing: a
            // group/meeting message is authorized:false, so without it the live marker-parse fallback would
            // render it while refetch hides it.
            conversationId,
            inboundMeta: JSON.stringify(inboundMetaObj),
            tokenCount: null,
            modelId: null,
            cost: null,
            latencyMs: null,
            createdAt: new Date().toISOString(),
          },
        });

        notifiedIds.add(msg.id);
        totalNewCount++;
        if (wakes) wakeCount++;
        if (w.alreadyAlerted) w.notificationsSinceFailureAlert++;
        recordNotification({
          at: new Date().toISOString(),
          from: senderLabel,
          subject: chat.topic ?? `${chat.chatType} chat`,
        });

        logger.info('New Teams message notification sent to primary agent', {
          chatId: chat.id,
          sender: senderLabel,
          chatType: chat.chatType,
        });
      }

      // Advance the per-chat window past what was read, including his own newest message or a system event, so a quiet chat is not read again.
      const previewAt = chat.lastMessagePreview?.createdDateTime;
      cursors.chats[chat.id] = previewAt && previewAt > newestMessageAt ? previewAt : newestMessageAt;
    }

    // The start point waits while a moved chat is unread: the chat list is read only back to it.
    if (unread === 0) cursors.since = pollStartIso;
    setConfigValue(w.key, JSON.stringify(cursors));

    // One unreadable chat is only logged; when none could be read, no Teams message is arriving.
    if (unread > 0 && unread === moved.length) recordPollFailure(account, w, readError);
    else recordPollSuccess(account, w);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Teams poll cycle failed', { accountId: account.id, error: msg });
    recordPollFailure(account, w, msg);
  }
  return { stored: totalNewCount, woken: wakeCount };
}

// ── Start / Stop ──

export function startTeamsWatcher(): void {
  if (pollTimer) {
    logger.warn('Teams watcher already running');
    return;
  }

  lastRoundAt = new Date().toISOString();
  watched.clear();   // every saved place is read again from its row
  logger.info('Starting Teams watcher', { pollInterval: POLL_INTERVAL_MS });

  // The timer always runs: each poll skips while Teams is off or disconnected, so a later switch or repair is watched.
  // The first poll is the first tick, staggered behind the Outlook watcher's 10s delay.
  pollTimer = setInterval(() => {
    if (polling) return;
    polling = true;
    pollForNewMessages().catch(err => {
      logger.error('Teams poll interval failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }).finally(() => { polling = false; });
  }, POLL_INTERVAL_MS);
}

export function stopTeamsWatcher(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
    watched.clear();
    userEmails.clear();
    logger.info('Teams watcher stopped');
  }
}
