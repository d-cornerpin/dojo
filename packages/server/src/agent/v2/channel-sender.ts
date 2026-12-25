// The one sender of queued replies to a person's channel (iMessage, SMS, email, Teams). A conversation's rows go
// oldest first and a waiting row holds the ones behind it. Each try runs in a scope that adopts its row and declares
// the row's own turn; its verdict is written on that row: delivered, due again after a wait, or failed for good.
// The ledger and the transports load on use: this module sits under the live-work reader.
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { formatRoutingMarker, withRoutingState, type InboundMeta } from '@dojo/shared';
import { getDb } from '../../db/connection.js';
import { afterCommit } from '../../db/unit.js';
import { createLogger } from '../../logger.js';
import { broadcast } from '../../gateway/ws.js';
import { asTurn, type TurnRoot } from '../turn-context.js';
import { repliesMidSend } from '../shared-state.js';
import { announceLiveWork } from '../live-work.js';
import { untilUserStop } from '../stop-waiters.js';
import { resolveRecipientDisplay } from '../../contacts/resolve-recipient.js';
import { getDefaultSender, STILL_UPLOADING } from '../../services/imessage-bridge.js';
import { fileVerdictSince, messagesVerdictSince } from '../../services/imessage-sent-check.js';
import { insertMessageIfAbsent } from '../../memory/message-store.js';
import type { FoldedVerdict } from './outbound.js';
import type { RefusalKind } from '../dojo-voice.js';

const logger = createLogger('channel-sender');

/** Where a reply goes. An iMessage with no `to` goes to the owner, looked up when it is sent. `toAgent`: the
 *  recipient is another Dojo's agent. */
export type ReplyAddress = (
  | { channel: 'imessage'; to: string | null }
  | { channel: 'sms'; to: string; from: string | null }
  | { channel: 'email'; to: string | null; messageId: string; service: 'gmail' | 'outlook' | null; account: string | null; fromOwner: boolean }
  | { channel: 'teams'; to: string | null; chatId: string; account: string | null }
) & { toAgent?: true };

/** The waits after each failed try: five tries, the last about 43 minutes after the first. */
const WAITS_MS = [30_000, 120_000, 600_000, 1_800_000];
/** A try the process died inside is due again this long after it began. */
const LEASE_MS = 600_000;
/** How often Messages is asked about a file it is still uploading. */
const UPLOAD_LOOK_MS = 30_000;
/** A start line goes on its first try within this long of being written, or not at all. */
const START_LINE_FRESH_MS = 60_000;
/** What a timed-out iMessage send writes on its row: the words may already have gone. */
const IMESSAGE_TIMED_OUT = 'the iMessage helper timed out; the text may already have gone';
/** A later try's two ways to wait: neither sends the words again. */
const HELD_BY_MESSAGES = 'Messages still holds it; it may yet go';
const SENT_UNREADABLE = 'the sent mail could not be read, to see whether the reply already went';

/** A verdict with the kind of refusal the sender found before any send, which the owner and the agent are told, and
 *  `why`: what the agent is told when the kind does not say it. `held`: Messages is still uploading a missed
 *  file, so a reply that did not land is not told as lost. */
type Verdict = FoldedVerdict & { refusal?: RefusalKind; why?: string; held?: boolean };

interface QueuedRow {
  id: string; agent_id: string; tool: string; turn_number: number | null; root_kind: string | null; root_id: string | null;
  conversation_id: string | null; attempts: number; next_attempt_at: number; payload_json: string; created_at: string;
}

/** The address of a reply to a request, from its inbound record or the turn's inbound context (same keys). */
export function replyAddressFor(meta: Omit<Partial<InboundMeta>, 'channel'> & { channel: string }): ReplyAddress | null {
  const a = channelAddress(meta);
  return a && meta.senderIsAgent ? { ...a, toAgent: true } : a;
}

function channelAddress(meta: Omit<Partial<InboundMeta>, 'channel'> & { channel: string }): ReplyAddress | null {
  const to = meta.recipientAddress ?? meta.sender ?? null;
  switch (meta.channel) {
    case 'imessage': return { channel: 'imessage', to: meta.sender ?? null };
    case 'sms': {
      const sms = meta.smsFromNumber ?? meta.sender;
      return sms ? { channel: 'sms', to: sms, from: meta.smsToNumber ?? null } : null;
    }
    case 'email': return meta.emailMessageId
      ? { channel: 'email', to, messageId: meta.emailMessageId, service: meta.emailService ?? null, account: meta.emailAccount ?? null, fromOwner: meta.relation === 'owner' }
      : null;
    // A group chat never gets an engine reply; replies there are the agent's own sends.
    case 'teams': return meta.chatId && meta.chatType !== 'group'
      ? { channel: 'teams', to, chatId: meta.chatId, account: meta.teamsAccount ?? null }
      : null;
    default: return null;
  }
}

export function pillLabel(a: ReplyAddress, to: string | null): string {
  switch (a.channel) {
    case 'imessage': {
      // An owner-bound reply names the owner now, so its waiting, sent and stopped marks read alike.
      const who = to ?? getDefaultSender();
      return `iMessage to ${who ? resolveRecipientDisplay('imessage', who) : 'the owner'}`;
    }
    case 'sms': return `SMS to ${resolveRecipientDisplay('sms', a.to)}`;
    case 'email': return `email to ${to ? resolveRecipientDisplay('email', to) : 'the sender'}`;
    case 'teams': return `Teams to chat ${a.chatId.slice(0, 8)}…`;
  }
}

/** The one writer of the dashboard's routing pill, a `[Reply routed via <label>]` system row. Rows are only added. */
export function writeRoutingPill(agentId: string, turnNumber: number | null, label: string): void {
  const id = uuidv4();
  const content = formatRoutingMarker(label);
  try {
    insertMessageIfAbsent({ id, agentId, role: 'system', content, turnNumber });
    afterCommit(() => broadcast({
      type: 'chat:message', agentId,
      message: { id, agentId, role: 'system' as const, content, tokenCount: null, modelId: null, cost: null, latencyMs: null, createdAt: new Date().toISOString() },
    }));
  } catch (err) {
    // The pill describes a send; it never breaks one.
    logger.warn('routing pill not written', { agentId, label, error: err instanceof Error ? err.message : String(err) }, agentId);
  }
}

export function isMidTry(rowId: string): boolean {
  return repliesMidSend.has(rowId);
}

export interface WaitingReply { channel: ReplyAddress['channel']; recipient: string | null; createdAt: string }

/** Replies of this agent still waiting to go out, newest first. */
export function pendingReplies(agentId: string): WaitingReply[] {
  try {
    return getDb().prepare(
      `SELECT channel, COALESCE(recipient_display, recipient_id) AS recipient, created_at AS createdAt FROM deliveries
        WHERE agent_id = ? AND outcome = 'pending' AND payload_json IS NOT NULL ORDER BY rowid DESC`,
    ).all(agentId) as WaitingReply[];
  } catch { return []; }
}

/** When the next reply can go: the earliest due time of the oldest waiting row of each conversation. */
export function nextReplyDueAt(): number | null {
  return (getDb().prepare(
    `SELECT MIN(d.next_attempt_at) AS due FROM deliveries d
      WHERE d.outcome = 'pending' AND d.payload_json IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM deliveries o
                         WHERE o.outcome = 'pending' AND o.payload_json IS NOT NULL
                           AND o.conversation_id = d.conversation_id AND o.rowid < d.rowid)`,
  ).get() as { due: number | null }).due;
}

/** Tries every reply due at `now`: each conversation's rows in the order written, stopping at its first failure. */
export async function deliverDueReplies(now: number): Promise<void> {
  // A try's lease and wait run from when it starts: `now` plus the time this pass has already spent.
  const passStartedAt = Date.now();
  try {
    const rows = getDb().prepare(
      `SELECT id, agent_id, tool, turn_number, root_kind, root_id, conversation_id, attempts, next_attempt_at, payload_json, created_at
         FROM deliveries WHERE outcome = 'pending' AND payload_json IS NOT NULL ORDER BY rowid`,
    ).all() as QueuedRow[];
    const queues = new Map<string, QueuedRow[]>();
    for (const row of rows) {
      const key = row.conversation_id ?? row.id;
      queues.set(key, [...(queues.get(key) ?? []), row]);
    }
    await Promise.all([...queues.values()].map(async (queue) => {
      if (queue.some((row) => repliesMidSend.has(row.id))) return;
      for (const row of queue) {
        const startsAt = now + Date.now() - passStartedAt;
        if (row.next_attempt_at > startsAt || !(await tryOnce(row, startsAt))) return;
      }
    }));
  } catch (err) {
    logger.error('a pass of the reply sender failed', { error: err instanceof Error ? err.message : String(err) });
  }
  (await import('./owed.js')).armOwedClock();
}

/** One try. The lease is taken first, so a row a crash leaves behind is due again only after it. True if delivered. */
async function tryOnce(row: QueuedRow, now: number): Promise<boolean> {
  const leased = getDb().prepare(
    `UPDATE deliveries SET attempts = attempts + 1, next_attempt_at = ?, updated_at = datetime('now')
      WHERE id = ? AND outcome = 'pending' AND next_attempt_at <= ?`,
  ).run(now + LEASE_MS, row.id, now).changes === 1;
  if (!leased) return false;
  repliesMidSend.add(row.id);
  try {
    const payload = await parsedPayload(row);
    let to: string | null = null;
    let verdict: Verdict;
    // Anything that throws before or around the send is a failed try like any other, so it counts toward the five.
    try {
      if (!payload) throw new Error('the queued reply cannot be read');
      to = payload.address.channel === 'imessage' && payload.address.to === null
        ? (await import('../../services/imessage-bridge.js')).getDefaultSender()
        : payload.address.to;
      const tool = payload.address.channel === 'imessage' ? 'imessage_send' : payload.address.channel === 'sms' ? 'sms_send' : null;
      // A row a crash left mid-try is checked against the receipts first: words on record are never sent twice, and a row with files then goes on for its files alone.
      const went = row.attempts > 0 && tool && to && row.root_kind && row.root_id ? (await import('../../receipts/store.js')).receiptOfSend(row.agent_id, {
        tool, recipient: to, rootKind: row.root_kind, rootId: row.root_id, since: row.created_at,
        sentText: tool === 'imessage_send' ? (await import('../../services/imessage-bridge.js')).stripSystemTags(payload.text) : payload.text,
      }) : null;
      verdict = went && !payload.files?.length ? { delivered: true, final: true, detail: 'sent before the restart; receipt on record', receiptId: went }
        : row.tool === 'engine-ack' && now - row.next_attempt_at > START_LINE_FRESH_MS
          ? { delivered: false, final: true, detail: 'a start line goes within a minute or not at all', receiptId: null }
          : await sendAsItsTurn(row, payload, to, went);
    } catch (err) {
      verdict = { delivered: false, final: false, detail: err instanceof Error ? err.message : String(err), receiptId: null };
    }
    return await recordVerdict(row, payload?.address ?? null, to, verdict, now);
  } finally {
    repliesMidSend.delete(row.id);
    announceLiveWork(row.agent_id);
  }
}

interface Payload { text: string; address: ReplyAddress; files?: string[]; filesSent?: string[]; smsFromPart?: number }

// A download or share link only this Mac can open, with the full stop after it: the sentence brings its own.
const LOCAL_LINK = /https?:\/\/localhost(?::\d+)?\/(?:api\/upload\/download|share)\/[^\s<>()[\]"'`]*[^\s<>()[\]"'`.,;:!?*_]\.?/gi;

/** The row's payload with its words as they leave: such a link gives way to `channelLine`'s sentence. The row keeps
 *  the model's own words, so what was already sent is compared in those. */
async function parsedPayload(row: QueuedRow): Promise<Payload | null> {
  try {
    const payload = JSON.parse(row.payload_json) as Payload;
    const { channelLine, sharedFileIdOf } = await import('../tools/util.js');
    const nameOf = getDb().prepare('SELECT filename FROM shared_files WHERE id = ?').pluck();
    const text = payload.text.replace(LOCAL_LINK, (found) => {
      const url = found.replace(/\.$/, '');
      return channelLine(url, (nameOf.get(sharedFileIdOf(url) ?? '') as string | undefined) ?? 'the file');
    });
    return { ...payload, text };
  } catch { return null; }
}

/** The check and the send, stamped with the row's own turn and request. The words go first, then the files; `wordsWent` is the receipt that proved them, so they go no more. */
function sendAsItsTurn(row: QueuedRow, payload: Payload, to: string | null, wordsWent: string | null = null): Promise<Verdict> {
  const root: TurnRoot | null = row.root_kind && row.root_id
    ? { kind: row.root_kind as TurnRoot['kind'], id: row.root_id, sourceMessageId: null, conversationId: row.conversation_id }
    : null;
  return asTurn(row.agent_id, { turnNumber: row.turn_number, root, convKey: null }, async (): Promise<Verdict> => {
    // A send waits between its tries, and an answer can be lost on the way back, so every try after the first looks
    // for the words where they would have gone before they go again. With files the look proves the words only, and
    // the files go, as with the receipt check.
    const since = Date.parse(row.created_at.replace(' ', 'T') + 'Z');
    const a = payload.address;
    if ((a.channel === 'imessage' || a.channel === 'email') && row.attempts > 0 && wordsWent === null && to !== null) {
      const body = a.channel === 'imessage' ? (await import('../../services/imessage-bridge.js')).stripSystemTags(payload.text) : payload.text;
      const state = !body ? 'unknown'
        : a.channel === 'imessage' ? messagesVerdictSince(to, body, since, true).state
        : await (await import('../../services/mail-sent-check.js')).mailReplyInSent(row.agent_id, a, body, since);
      if (state === 'pending' || state === 'unreadable') {
        const why = state === 'pending' ? HELD_BY_MESSAGES : SENT_UNREADABLE;
        return { delivered: false, final: false, detail: why, why, receiptId: null };
      }
      if (state === 'sent') {
        const tool = a.channel === 'imessage' ? 'imessage_send' : a.service === 'gmail' ? 'gmail_reply' : 'outlook_reply';
        const { writeToolReceipt } = await import('../../receipts/store.js');
        const receiptId = writeToolReceipt({ agentId: row.agent_id, tool, tier: 3, verified: false, basis: 'refetch', recipient: to, sentText: body, detail: { route: 'auto', textLength: body.length } });
        if (!payload.files?.length) return { delivered: true, final: true, detail: `found in ${a.channel === 'imessage' ? 'Messages' : 'Sent'}; not sent again`, receiptId };
        wordsWent = receiptId;
      }
    }
    const refused = await refusalOf(row.agent_id, payload.address, to);
    if (refused !== null || to === null) return { delivered: false, final: true, detail: refused?.detail ?? null, receiptId: null, refusal: refused?.kind };
    // A file on the row's record as sent goes no more.
    const sentBefore = payload.filesSent ?? [];
    const files = (payload.files ?? []).filter((f) => !sentBefore.includes(f));
    const noteSent = (file: string): void => {
      sentBefore.push(file);
      getDb().prepare(`UPDATE deliveries SET payload_json = json_set(payload_json, '$.filesSent', json(?)) WHERE id = ?`).run(JSON.stringify(sentBefore), row.id);
    };
    const sendsFrom = Date.now();
    const sent = await sendWordsThenFiles({ id: row.id, agentId: row.agent_id, channel: payload.address.channel }, to, files,
      wordsWent === null && (payload.text || !payload.files?.length) ? async () => {
        // A try after the first may follow a lost answer: Twilio is asked for the words before they go again.
        const res = await sendBy(row.agent_id, payload.text, payload.address, to, payload.smsFromPart ?? 0, row.attempts > 0 ? since : undefined);
        // A long SMS that failed midway: the row's payload says where the next try starts, so the parts already
        // delivered go no more. One parameterised update; the next pass reads the payload fresh.
        if (!res.ok && res.nextPart !== undefined && res.nextPart > (payload.smsFromPart ?? 0)) {
          getDb().prepare(`UPDATE deliveries SET payload_json = json_set(payload_json, '$.smsFromPart', ?) WHERE id = ?`).run(res.nextPart, row.id);
        }
        return res;
      } : null, { onSent: noteSent });
    const { words } = sent;
    // What an earlier try already delivered counts: words on record, or a file.
    const delivered = sent.delivered || wordsWent !== null || sentBefore.length > 0;
    if (words && (!words.delivered || files.length === 0)) return words;
    const named = (m: { file: string; why: string }): string => `${path.basename(m.file)} (${m.why})`;
    const uploading = sent.missed.filter((m) => m.why === STILL_UPLOADING);
    const lost = sent.missed.filter((m) => m.why !== STILL_UPLOADING).map(named);
    for (const m of uploading) followUpload(row.agent_id, to, m.file, sendsFrom);
    // A row with only uploading files says so first: the undelivered count leaves it out (`dojo-voice.ts`).
    const detail = sent.missed.length > 0 ? `${lost.length > 0 ? 'not delivered' : 'still uploading'}: ${sent.missed.map(named).join(', ')}` : null;
    const held = uploading.length > 0;
    // The agent hears of a lost file once: here when something went, another is still uploading, or the reply is not
    // an answer (it gets no undelivered notice), else by the undelivered notice, which names the files.
    if (lost.length > 0 && (delivered || held || row.tool === 'download-links')) await tellOfFilesNotSent(row.agent_id, to, lost);
    return { delivered, held, final: true, detail: [words?.detail, detail].filter(Boolean).join('; ') || null, receiptId: words?.receiptId ?? wordsWent, why: delivered ? undefined : `its file(s) were ${detail}` };
  });
}

/** What words then files came to: the words' verdict (null with none) and each file that did not go, with why.
 *  Delivered when the words went, or with no words when any file went. */
export interface WordsThenFiles { words: FoldedVerdict | null; missed: Array<{ file: string; why: string }>; delivered: boolean }

/** THE send of words with files, for the reply sender and the agent's own send alike: the words first, and when they
 *  fail nothing else goes; then each file once, a missed file final for that file. Each part is a try under
 *  `adopted`, which writes no row: the caller records the one verdict. */
export async function sendWordsThenFiles(
  adopted: { id: string; agentId: string; channel: ReplyAddress['channel'] },
  to: string,
  files: readonly string[],
  sendWords: (() => Promise<{ ok: boolean; final?: boolean; detail?: string | null }>) | null,
  opts: { agentId?: string; onSent?: (file: string) => void } = {},
): Promise<WordsThenFiles> {
  const { withAdoptedOutbound } = await import('./outbound.js');
  const { sendIMessageWithAttachment, iMessageFileRefusal, STOP_DETAIL } = await import('../../services/imessage-bridge.js');
  // One wait for the whole send: the run may end, and lower its stop flag, while a cut file is still being waited for.
  const wait = opts.agentId ? untilUserStop(opts.agentId) : null;
  let halted = wait?.already ?? false;
  void wait?.stopped.then(() => { halted = true; });
  try {
    const words = sendWords ? await withAdoptedOutbound(adopted, sendWords) : null;
    if (words && !words.delivered) return { words, missed: [], delivered: false };
    const missed: WordsThenFiles['missed'] = [];
    for (const file of files) {
      let why = halted ? STOP_DETAIL['not-started'] : iMessageFileRefusal(file);
      if (!why && !(await withAdoptedOutbound(adopted, async () => { why = await sendIMessageWithAttachment(to, file, opts); return { ok: why === null }; })).delivered) {
        why ??= 'Messages could not send it';
      }
      if (why) missed.push({ file, why });
      else opts.onSent?.(file);
    }
    return { words, missed, delivered: words !== null || missed.length < files.length };
  } finally {
    wait?.dispose();
  }
}

/** A file Messages is still uploading is never sent again: its row there is asked while it says pending, and only
 *  a failure is told. */
function followUpload(agentId: string, to: string, file: string, sinceMs: number): void {
  setTimeout(() => {
    const verdict = fileVerdictSince(to, file, sinceMs);
    if (verdict.state === 'pending') return followUpload(agentId, to, file, sinceMs);
    if (verdict.state !== 'failed') return;
    void tellOfFilesNotSent(agentId, to, [`${path.basename(file)} (Messages did not send it, error ${verdict.error})`])
      .catch((err) => logger.warn('a failed upload was not told', { error: err instanceof Error ? err.message : String(err) }, agentId));
  }, UPLOAD_LOOK_MS).unref();
}

/** Files of a reply that have not reached the person: the agent is woken to tell the person in its own words. */
async function tellOfFilesNotSent(agentId: string, to: string, missed: string[]): Promise<void> {
  const { tellAgentAndWake, requesterReachSentence } = await import('../wake-with-notice.js');
  await tellAgentAndWake({
    agentId, from: 'File delivery',
    brief: `these file(s) of your reply have not reached ${to} over iMessage: ${missed.join(', ')}. They are in the dashboard too. `
      + `Tell them so in your own words; do not tell them the files were sent. ${await requesterReachSentence(to)}`,
  });
}

/** The check before any send: the agent holds the channel, iMessage is switched on, the person is approved, an SMS
 *  has a number whose texts are on. Final if not. */
async function refusalOf(agentId: string, a: ReplyAddress, to: string | null): Promise<{ kind: RefusalKind; detail: string } | null> {
  const { engineMayRouteTo, engineRouteRefusalReason } = await import('../access/engine-route.js');
  const agent = getDb().prepare('SELECT status FROM agents WHERE id = ?').get(agentId) as { status: string } | undefined;
  if (!agent || agent.status === 'terminated') return { kind: 'agent-ended', detail: 'the agent was ended' };
  if (!engineMayRouteTo(agentId, a.channel)) return { kind: 'no-grant', detail: engineRouteRefusalReason(a.channel) };
  if (a.channel === 'imessage' && !(await import('../../services/imessage-bridge.js')).isIMessageSwitchedOn()) {
    return { kind: 'imessage-off', detail: 'iMessage is switched off in Settings' };
  }
  const { mayAnswer } = await import('./channel-auth.js');
  const approved = to !== null && mayAnswer(a.channel, to, 'agent', a.channel === 'email' ? { emailService: a.service ?? undefined, account: a.account, fromOwner: a.fromOwner } : undefined);
  if (!approved) return { kind: 'not-approved', detail: `${to ?? 'the recipient'} is no longer on the approved list` };
  if (a.channel !== 'sms') return null;
  const { getDefaultFromNumber, isSmsEnabled } = await import('../../twilio/auth.js');
  const from = a.from ?? getDefaultFromNumber();
  if (!from) return { kind: 'no-from-number', detail: 'no number to send the SMS from' };
  return isSmsEnabled(from) ? null : { kind: 'sms-off', detail: `texts are switched off for ${from}` };
}

async function sendBy(agentId: string, text: string, a: ReplyAddress, to: string, smsFromPart: number, smsSince?: number): Promise<{ ok: boolean; final?: boolean; detail?: string | null; nextPart?: number }> {
  const { writeToolReceipt } = await import('../../receipts/store.js');
  if (a.channel === 'imessage') {
    const { sendIMessageText, stripSystemTags } = await import('../../services/imessage-bridge.js');
    const body = stripSystemTags(text);
    if (!body) return { ok: false, final: true, detail: 'nothing left to send' };
    const result = await sendIMessageText(to, body);
    // A timed-out helper may already have handed the text to Messages, so the row says so and the words are checked there.
    if (result === 'timed-out') return { ok: false, detail: IMESSAGE_TIMED_OUT };
    const ok = result === 'sent';
    // The bridge reports the send's result, and the receipt says so.
    if (ok) writeToolReceipt({ agentId, tool: 'imessage_send', tier: 3, verified: false, basis: 'exit-code', recipient: to, sentText: body, detail: { route: 'auto', textLength: body.length } });
    return { ok };
  }
  if (a.channel === 'sms') {
    const { sendSms } = await import('../../twilio/client.js');
    const { getDefaultFromNumber } = await import('../../twilio/auth.js');
    const res = await sendSms(to, text, a.from ?? getDefaultFromNumber() ?? '', undefined, smsFromPart, smsSince);
    if (!res.ok) return { ok: false, final: res.final || (!!res.status && res.status >= 400 && res.status < 500 && res.status !== 429), detail: res.error, nextPart: res.nextPart };
    const sid = res.data.sid;
    writeToolReceipt({ agentId, tool: 'sms_send', tier: 1, verified: !!sid, basis: sid ? 'provider-id' : 'http-status', providerId: sid ?? null, recipient: to, sentText: text, detail: { route: 'auto', textLength: text.length } });
    return { ok: true };
  }
  const { executeTool } = await import('../tools/index.js');
  const call = a.channel === 'email'
    ? { name: a.service === 'gmail' ? 'gmail_reply' : 'outlook_reply', arguments: { message_id: a.messageId, body: text, ...(a.account ? { account: a.account } : {}) } }
    : { name: 'teams_send_message', arguments: { chat_id: a.chatId, message: text, ...(a.account ? { account: a.account } : {}) } };
  const o = await executeTool(agentId, { id: uuidv4(), ...call });
  if (o.kind === 'applied') return { ok: true };
  // A refusal will not change on its own, except a rate limit.
  return { ok: false, final: o.kind === 'refused' && o.result.errorCode !== 'RATE_LIMITED', detail: o.result.content.slice(0, 300) };
}

async function recordVerdict(row: QueuedRow, address: ReplyAddress | null, to: string | null, v: Verdict, now: number): Promise<boolean> {
  const attempts = row.attempts + 1;
  // A start line gets one try: after a wait it would arrive late, perhaps after the answer.
  if (!v.delivered && !v.final && row.tool !== 'engine-ack' && attempts <= WAITS_MS.length) {
    getDb().prepare(
      "UPDATE deliveries SET next_attempt_at = ?, detail = ?, updated_at = datetime('now') WHERE id = ? AND outcome = 'pending'",
    ).run(now + WAITS_MS[attempts - 1], v.detail, row.id);
    logger.warn('a reply did not go out; it will be tried again', { deliveryId: row.id, attempts, reason: v.detail }, row.agent_id);
    return false;
  }
  const { resolvePendingDelivery } = await import('./deliveries.js');
  const written = resolvePendingDelivery(row.id, {
    outcome: v.delivered ? 'delivered' : 'failed', detail: v.detail, recipientId: to, receiptId: v.receiptId,
  });
  // Null: the row already ended elsewhere (a restarted sender resent it after the lease); that verdict stands.
  if (written === null) return false;
  if (written.kind === 'failed') {
    // The row stays pending under its lease and is tried again when it ends.
    logger.error('a reply\'s verdict could not be recorded', { deliveryId: row.id, turnNumber: row.turn_number, conversationId: row.conversation_id, error: written.detail }, row.agent_id);
    return false;
  }
  const label = address ? pillLabel(address, to) : 'its channel';
  if (v.delivered) {
    writeRoutingPill(row.agent_id, row.turn_number, label);
    return true;
  }
  logger.error('a reply could not be delivered', { deliveryId: row.id, attempts, reason: v.detail }, row.agent_id);
  const { plainWhy, tellOfUndeliveredReply } = await import('../dojo-voice.js');
  const why = v.why ?? plainWhy(v.refusal, address?.channel);
  writeRoutingPill(row.agent_id, row.turn_number, withRoutingState(label, 'not delivered', why));
  // Telling the owner and the agent never undoes or blocks the verdict.
  if (!v.held) try { tellOfUndeliveredReply(row.id, label, why); } catch (err) {
    logger.warn('an undelivered reply was not told', { deliveryId: row.id, error: err instanceof Error ? err.message : String(err) }, row.agent_id);
  }
  return false;
}
