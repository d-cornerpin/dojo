// ════════════════════════════════════════════════════════════════════════════
// COMMUNICATION verbs: chat attachments (show_to_user), publishing (share_file,
// share_publicly), iMessage, SMS, voice calls, and raise.
// The three dynamic `await import('.../twilio/voice-outbound.js')` calls MUST stay
// dynamic: that module's top level reads config/platform.js, which lands in the toolbox
// graph ahead of the partial vi.mock in the suites. The sharePathGuard body calls are
// live protections; do not drop them.
// ════════════════════════════════════════════════════════════════════════════

import * as effectFs from '../../effects/fs.js';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type { ToolErrorCode } from '@dojo/shared';
import { getDb } from '../../../db/connection.js';
import { setConfigValue } from '../../../config/config-value.js';
// The four outbound-send walls below keep position, message, and audit row; only
// the predicate moved to this agent's own channel grant, an owner-editable row.
import { mayUseChannel, mayReachOthersOn } from '../../access/read.js';
import { writeToolReceipt } from '../../../receipts/store.js';
import { turnContext } from '../../turn-context.js';
import { NOTHING_RAN } from '../../engine-lines.js';
import { refuseSendWithNoRecipient, routedReplyWords, reachablePeople, refuseOutsideGrant } from '../../v2/send-recipient.js';
import { sharePathGuard } from '../../path-guards.js';
import { guessMimeType } from '../../../services/email-attachments.js';
import { auditLog, filesNotCarried, linkReach, permissionDeniedMessage, registerLinkForPerson, withoutLocalLinks } from '../util.js';
import { appendTeamsSafeSender, appendMailSafeSender } from '../../../services/channel-safe-senders.js';
import { createPublicShare } from '../../../services/public-share.js';
import { checkPermission } from '../../permissions.js';
import { executeSmsSend } from '../../../twilio/sms-outbound.js';
import { followUpload } from '../../v2/channel-sender.js';
import { listGoogleAccounts } from '../../../google/accounts.js';
import { listMicrosoftAccounts } from '../../../microsoft/accounts.js';
import { parseSafeSenders, reloadApprovedSenders, getSafeSenders, getIMBridgeStatus, findSafeSenderByAddress, sendIMessageWithAttachments, STOP_DETAIL, MAX_IMESSAGE_FILE_BYTES } from '../../../services/imessage-bridge.js';
import { iMessageListHasHumanOwner } from '../../../services/imessage-owner-gate.js';
import { sanitizeForIMessage } from '../../../services/imessage-sanitize.js';
import { getSmsReachability } from '../../../services/capability-registry.js';
import { checkRaise } from '../../../services/raise/raises.js';
import { queuePendingAttachments, queueLinkArtifact, type PendingAttachment } from '../../pending-attachments.js';
import { subjectStands } from '../../../services/watcher-owner-cards.js';
import { savedForm } from '../../../services/saved-number.js';
import { syncSafeSenderToContacts } from '../../../contacts/from-safe-senders.js';
import type { ToolHandlerMap } from '../handler.js';
import { homeDir } from '../../../home.js';
import { userWords, currentAddress } from '../../v2/turn-address.js';
import { ownerAskedInThisTurn } from '../../../work/row-authority.js';
import { attachToCallRow } from '../../../memory/message-store.js';
import { ownOutputBroadcast } from '../../interagent-broadcast.js';
import { broadcast } from '../../../gateway/ws.js';
import { createLogger } from '../../../logger.js';

const logger = createLogger('comms');

const ADD_SENDER_NEEDS_OWNER = 'Adding someone to the approved list needs the owner to ask for it in their own message. Ask them, and do it when they say so.';
const NO_CHANNEL_GRANT = 'Permission denied: this agent has no grant for this channel, so nothing was sent. The owner or the main agent can give it.';

const categorize = (mimeType: string, filename: string): 'image' | 'pdf' | 'text' | 'office' | 'audio' | 'video' | 'unknown' => {
  if (['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mimeType)) return 'image';
  if (mimeType === 'application/pdf') return 'pdf';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType.startsWith('video/')) return 'video';
  const ext = path.extname(filename).toLowerCase();
  if (['.txt', '.md', '.csv', '.json', '.xml', '.html', '.js', '.ts', '.py', '.sh', '.yaml', '.yml'].includes(ext)) return 'text';
  if (['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx'].includes(ext)) return 'office';
  if (mimeType.startsWith('text/')) return 'text';
  return 'unknown';
};

/** A file as a chat attachment, cloned into the agent's uploads unless already there so the chat's file route serves it. */
function intoUploads(agentId: string, srcPath: string, size: number): PendingAttachment {
  const uploadsDir = path.join(homeDir(), '.dojo', 'uploads', agentId);
  effectFs.mkdirSync(uploadsDir, { recursive: true });
  const fileId = uuidv4();
  const filename = path.basename(srcPath);
  let destPath = srcPath;
  if (path.dirname(path.resolve(srcPath)) !== path.resolve(uploadsDir)) {
    // The id in the name keeps two same-named files apart.
    destPath = path.join(uploadsDir, `${fileId}_${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`);
    effectFs.copyFileSync(srcPath, destPath);
  }
  const mimeType = guessMimeType(filename);
  return { fileId, filename, mimeType, size, path: destPath, category: categorize(mimeType, filename) };
}

/** Shows the files a send really delivered under that send in the chat; a failure here never undoes the send. */
function showSentFiles(agentId: string, callId: string, files: string[]): void {
  try {
    const row = attachToCallRow(agentId, callId, () => files.map((p) => intoUploads(agentId, p, effectFs.statSync(p).size)));
    if (row) broadcast(ownOutputBroadcast({ interAgentTurn: row.lane === 'a2a', agentId, agentName: null, id: row.id, role: 'assistant', content: '', createdAt: new Date().toISOString(), attachments: row.attachments as PendingAttachment[] }));
  } catch (err) {
    logger.warn('the sent files were not added to the chat', { agentId, error: err instanceof Error ? err.message : String(err) }, agentId);
  }
}

export const commsHandlers: ToolHandlerMap = {
  async "share_file"({ agentId, args }) {
    let content = '';
    let isError = false;
    let errorCode: ToolErrorCode | undefined;
    // Minting a public URL is a read that leaves the box: same sensitive-path list
    // and file_read permission every read tool uses.
    const shareGuard = await sharePathGuard('share_file', args.path as string);
    if (!shareGuard.allowed) {
      auditLog(agentId, 'share_file', shareGuard.absPath, 'denied', shareGuard.reason);
      content = shareGuard.blockedMessage ?? permissionDeniedMessage(shareGuard.reason, agentId);
      isError = true; errorCode = 'PERMISSION_DENIED';
      return { content, isError, ...(errorCode !== undefined ? { errorCode } : {}) };
    }
    const sharePath = shareGuard.absPath;
    if (!path.isAbsolute(sharePath)) {
      content = 'Error: Path must be absolute. Use ~ for home directory.';
      isError = true;
      return { content, isError, ...(errorCode !== undefined ? { errorCode } : {}) };
    }
    if (!effectFs.existsSync(sharePath)) {
      content = `Error: File not found: ${sharePath}`;
      isError = true;
      return { content, isError, ...(errorCode !== undefined ? { errorCode } : {}) };
    }
    const stat = effectFs.statSync(sharePath);
    if (stat.isDirectory()) {
      content = `Error: ${sharePath} is a directory, not a file. Use file_list to see its contents.`;
      isError = true;
      return { content, isError, ...(errorCode !== undefined ? { errorCode } : {}) };
    }
    const downloadUrl = registerLinkForPerson(agentId, sharePath);
    if (!downloadUrl) {
      content = `Error: Failed to register file for sharing.`;
      isError = true;
      return { content, isError, ...(errorCode !== undefined ? { errorCode } : {}) };
    }
    queueLinkArtifact(agentId, sharePath, { url: downloadUrl });
    content = `Download link for ${path.basename(sharePath)}: ${downloadUrl}\n\n${linkReach(downloadUrl)}`;
    auditLog(agentId, 'share_file', sharePath, 'success', downloadUrl);
    return { content, isError, ...(errorCode !== undefined ? { errorCode } : {}) };
  },

  async "show_to_user"({ agentId, args }) {
    let content = '';
    let isError = false;
    const filePaths = args.file_paths as string[] | undefined;
    const caption = (args.caption as string | undefined) ?? '';
    // The caption is captured as an end-of-turn safety net: if the model writes no
    // terminal text after this call, the engine surfaces it so files don't vanish silently.
    if (!Array.isArray(filePaths) || filePaths.length === 0) {
      content = 'Error: file_paths is required and must be a non-empty array of absolute file paths.';
      isError = true;
      return { content, isError };
    }
    if (filePaths.length > 10) {
      content = 'Error: too many files (max 10 per call). Make multiple show_to_user calls if needed.';
      isError = true;
      return { content, isError };
    }

    const attachments: PendingAttachment[] = [];
    for (const srcPath of filePaths) {
      try {
        if (!effectFs.existsSync(srcPath)) {
          content = `Error: file not found: ${srcPath}`;
          isError = true;
          break;
        }
        const stat = effectFs.statSync(srcPath);
        if (!stat.isFile()) {
          content = `Error: not a file: ${srcPath}`;
          isError = true;
          break;
        }
        const filename = path.basename(srcPath);
        const mimeType = guessMimeType(filename);
        const category = categorize(mimeType, filename);

        // show_to_user is for inline chat media; documents belong in the CANVAS.
        // Reject them here so weaker models get pointed at the right surface.
        if (category === 'pdf' || category === 'text' || category === 'office' || category === 'unknown') {
          content = `Error: "${filename}" is a document, not an image, show_to_user is for images (and short audio/video clips) shown inline in the chat. Documents render in the CANVAS: a canvas-renderable file auto-opens the moment you write it (file_write, or creating a Word/Excel/PDF), or call canvas_render({ path: "${srcPath}" }) to (re)open it. Using show_to_user here would give the user a useless download chip instead of a readable preview.`;
          isError = true;
          break;
        }

        attachments.push(intoUploads(agentId, srcPath, stat.size));
      } catch (err) {
        content = `Error processing ${srcPath}: ${err instanceof Error ? err.message : String(err)}`;
        isError = true;
        break;
      }
    }
    if (isError) return { content, isError };

    // Queue for the agent's NEXT assistant message instead of inserting a synthetic
    // message: mid-loop insertion broke the alternation invariant; the runtime drains
    // this queue when it persists that message.
    queuePendingAttachments(agentId, attachments, caption);

    const fileList = attachments.map(a => {
      const url = registerLinkForPerson(agentId, a.path, a.size);
      return url
        ? `${a.filename} (${a.category}) -> shareable link: ${url}`
        : `${a.filename} (${a.category})`;
    }).join('\n');
    const stayed = filesNotCarried(agentId);
    content = `Queued ${attachments.length} file(s) for your next reply (they attach as thumbnails):\n${fileList}\n${stayed ? `${stayed}\n` : ''}When you point the user to a file, give them the shareable link above, never a raw file path. Now write your reply text in your next assistant message. Do NOT call show_to_user again for these same files.`;
    return { content, isError };
  },

  async "add_safe_sender"({ agentId, args }) {
    let content = '';
    let isError = false;
    const channelArg = args.channel as string | undefined;
    const addressArg = args.address as string | undefined;
    if (!channelArg || !addressArg) {
      content = 'Error: both `channel` and `address` are required.';
      isError = true;
      return { content, isError };
    }
    // Who the Dojo may reach changes only on the owner's own words in the message this turn answers.
    if (!ownerAskedInThisTurn(agentId, args.user_quote).ok) return { content: ADD_SENDER_NEEDS_OWNER, isError: true };
    const userQuote = String(args.user_quote).trim();
    const validChannels = ['imessage', 'gmail', 'outlook', 'teams'];
    if (!validChannels.includes(channelArg)) {
      content = `Error: channel must be one of: ${validChannels.join(', ')}`;
      isError = true;
      return { content, isError };
    }
    const address = savedForm(addressArg);
    if (!address) {
      content = 'Error: address is empty.';
      isError = true;
      return { content, isError };
    }
    const name = ((args.name as string | undefined) ?? address).trim() || address;
    const description = (args.description as string | undefined)?.trim() || undefined;
    const sharingLevel = (args.sharing_level as string | undefined) ?? 'dont_overshare';
    const isAgent = args.is_agent === true;
    const validLevels = ['open_book', 'dont_overshare', 'cautious', 'project_only'];
    if (!validLevels.includes(sharingLevel)) {
      content = `Error: sharing_level must be one of: ${validLevels.join(', ')}`;
      isError = true;
      return { content, isError };
    }
    if (sharingLevel === 'project_only' && !description) {
      content = 'Error: sharing_level=project_only requires a description naming the specific project.';
      isError = true;
      return { content, isError };
    }
    // Audit gets a truncated quote; the full quote stays in the tool-call args.
    const auditQuote = userQuote.length > 200
      ? userQuote.slice(0, 200) + '…'
      : userQuote;

    const sender = {
      address,
      name,
      description,
      is_primary: false,
      sharing_level: sharingLevel as 'open_book' | 'dont_overshare' | 'cautious' | 'project_only',
      is_agent: isAgent,
    };

    try {
      if (channelArg === 'imessage') {
        // Own config key with a bridge cache: read, dedup, write, hot-reload so the
        // bridge picks up the sender at once (same flow as the Settings.tsx write path).
        const db = getDb();
        const row = db.prepare("SELECT value FROM config WHERE key = 'imessage_approved_senders'").get() as { value: string } | undefined;
        const existing = parseSafeSenders(row?.value ?? null);
        // The agent never creates or changes the owner: with no human owner set the
        // entry would sit alone, and owner rights come only from Settings.
        if (!iMessageListHasHumanOwner()) {
          content = 'I cannot add this person yet: no owner is set for iMessage. Ask the owner to set their own number in Settings → Channels → iMessage Bridge first, then I can add others.';
          isError = true;
          auditLog(agentId, 'add_safe_sender', `imessage:${address}`, 'denied', `no owner set; quote: "${auditQuote}"`);
          return { content, isError };
        }
        if (findSafeSenderByAddress(existing, address)) {
          content = `${name} (${address}) is already on the iMessage safe-sender list. No change.`;
          isError = false;
          auditLog(agentId, 'add_safe_sender', `imessage:${address}`, 'success', `already on list; quote: "${auditQuote}"`);
          return { content, isError };
        }
        // Always a non-owner entry (is_primary false); the owner record is never touched.
        const next = [...existing, sender];
        setConfigValue('imessage_approved_senders', JSON.stringify(next));
        try { reloadApprovedSenders(); } catch { /* bridge may not be running */ }
        // Mirror into contacts so the trusted name resolves later (best-effort).
        try {
          syncSafeSenderToContacts('imessage', sender, agentId);
        } catch { /* contacts mirror is best-effort */ }
        content =
          `Added ${name} (${address}) to the iMessage safe-sender list (sharing level: ${sharingLevel}). ` +
          `Future iMessages from this address will auto-route a reply when you respond. ` +
          `${next.length} safe sender(s) total.`;
        isError = false;
        auditLog(agentId, 'add_safe_sender', `imessage:${address}`, 'success', `level=${sharingLevel}; quote: "${auditQuote}"`);
      } else if (channelArg === 'teams') {
        // Teams: single shared list (no slot today).
        const result = appendTeamsSafeSender(sender);
        if (!result.added) {
          content = `${name} (${address}) is already on the Teams safe-sender list. No change.`;
          isError = false;
          auditLog(agentId, 'add_safe_sender', `teams:${address}`, 'success', `already on list; quote: "${auditQuote}"`);
          return { content, isError };
        }
        content =
          `Added ${name} (${address}) to the Teams safe-sender list (sharing level: ${sharingLevel}). ` +
          `The engine will auto-route their next Teams DM back to them when you respond. ` +
          `${result.totalSenders} safe sender(s) total.`;
        isError = false;
        auditLog(agentId, 'add_safe_sender', `teams:${address}`, 'success', `level=${sharingLevel}; quote: "${auditQuote}"`);
      } else {
        // gmail / outlook are per-slot. On the agent's mailbox a safe sender is answered, so it must be able to
        // send; on the owner's the list only decides whose mail wakes the agent.
        const slot = args.slot as string | undefined;
        if (slot !== 'agent' && slot !== 'user') {
          content = `Error: \`slot\` is required for ${channelArg} (must be "agent" or "user"). The slot identifies which mailbox\'s list to add to, the agent\'s own ${channelArg} account or the user\'s personal ${channelArg} account.`;
          isError = true;
          auditLog(agentId, 'add_safe_sender', `${channelArg}:${address}`, 'error', `missing slot arg; quote: "${auditQuote}"`);
          return { content, isError };
        }
        // The named mailbox, else the slot's first connected one: its switches, its address, and its id for the list.
        const mailboxes = (channelArg === 'gmail' ? listGoogleAccounts(slot) : listMicrosoftAccounts(slot)).filter(a => a.connected);
        const asked = typeof args.account === 'string' ? args.account.trim().toLowerCase() : '';
        const account = asked ? mailboxes.find(a => a.email?.toLowerCase() === asked) : mailboxes[0];
        if (!account) {
          const connected = mailboxes.map(a => a.email).filter(Boolean).join(', ');
          content = `Error: no connected ${channelArg} mailbox ${asked ? `"${asked}" ` : ''}on the ${slot} slot. Connected: ${connected || 'none'}. Nothing was added.`;
          auditLog(agentId, 'add_safe_sender', `${channelArg}/${slot}:${address}`, 'error', `no such mailbox; quote: "${auditQuote}"`);
          return { content, isError: true };
        }
        const accountEmail = account.email;
        if (slot === 'agent' && !account.sendEmail) {
          const acctLabel = accountEmail ? `${accountEmail} (the ${slot} slot)` : `the ${slot} slot`;
          const channelLabel = channelArg === 'gmail' ? 'Gmail' : 'Outlook';
          const switchName = 'The agent may send from this account';
          content =
            `Refused: ${acctLabel} has "${switchName}" turned OFF on the ${channelLabel} integration. ` +
            `Safe senders are only useful on a slot that can actually auto-reply, so adding them here would be misleading. ` +
            `Tell ${userWords(currentAddress(agentId))} that the owner needs to open Settings → Channels and toggle "${switchName}" ON for ${acctLabel}, then retry. ` +
            `Don't try this call again until they confirm they've turned it on.`;
          isError = true;
          auditLog(agentId, 'add_safe_sender', `${channelArg}:${address}`, 'denied', `slot=${slot} sendEmail=off; quote: "${auditQuote}"`);
          return { content, isError };
        }
        const result = appendMailSafeSender(channelArg as 'gmail' | 'outlook', account.id, sender);
        const channelHumanLabel = channelArg === 'gmail' ? 'Gmail' : 'Outlook';
        const slotLabel = accountEmail ? `${accountEmail} (${slot} slot)` : `${slot} slot`;
        if (!result.added) {
          content = `${name} (${address}) is already on the ${channelHumanLabel} safe-sender list for ${slotLabel}. No change.`;
          isError = false;
          auditLog(agentId, 'add_safe_sender', `${channelArg}/${slot}:${address}`, 'success', `already on list; quote: "${auditQuote}"`);
          return { content, isError };
        }
        content =
          `Added ${name} (${address}) to the ${channelHumanLabel} safe-sender list for ${slotLabel} ` +
          `(sharing level: ${sharingLevel}). ` +
          (!subjectStands(channelArg as 'gmail' | 'outlook', account.id)
            ? `Their mail wakes nobody until the owner turns on ${account.watchEmail ? channelHumanLabel : '"Monitor incoming email"'} for this mailbox in Settings → Channels. `
            : slot === 'agent'
            ? 'When they write to this mailbox, the engine will auto-route your response back. '
            : 'Their mail to this mailbox wakes you; the engine never sends your response to them on its own. ') +
          `${result.totalSenders} safe sender(s) total on this slot.`;
        isError = false;
        auditLog(agentId, 'add_safe_sender', `${channelArg}/${slot}:${address}`, 'success', `level=${sharingLevel}; quote: "${auditQuote}"`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      content = `Error adding safe sender: ${msg}`;
      isError = true;
      auditLog(agentId, 'add_safe_sender', `${channelArg}:${address}`, 'error', msg);
    }
    return { content, isError };
  },

  async "imessage_list_contacts"({ agentId }) {
    let content = '';
    let isError = false;
    const others = mayReachOthersOn(agentId, 'imessage');
    const all = getSafeSenders().filter((s) => others || s.is_primary);
    if (all.length === 0) {
      content = `No iMessage safe sender you may text is configured on this server. Tell ${userWords(currentAddress(agentId))} that the owner can add contacts in Settings → Channels → iMessage Bridge if they want you to text someone.`;
      isError = false;
      return { content, isError };
    }
    const lines = all.map(s => {
      const role = s.is_primary ? 'PRIMARY USER' : `sharing: ${s.sharing_level}`;
      const desc = s.description ? ` - ${s.description}` : '';
      return `  - ${s.name} <${s.address}>${desc} [${role}]`;
    });
    content =
      `${all.length} safe sender(s) configured:\n${lines.join('\n')}\n\n` +
      `Pick the contact that best matches what the person you are talking to said. To iMessage them, ` +
      `call imessage_send with recipient="<address>" (the angle-bracketed value above). ` +
      `If two or more contacts plausibly fit, ask ${userWords(currentAddress(agentId))} which one they meant before sending. ` +
      `Honor each contact's sharing_level when deciding what to share.`;
    isError = false;
    return { content, isError };
  },

  async "imessage_send"({ agentId, args, callId }) {
    let content = '';
    let isError = false;
    let recipient = args.recipient as string | undefined;
    const message = typeof args.message === 'string' ? withoutLocalLinks(args.message) : '';
    const attachmentPaths = Array.isArray(args.attachments)
      ? (args.attachments as unknown[]).filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : [];


    // Recipient resolution is two-stage: find the intended recipient, then confirm
    // it is on the safe-sender allowlist, so the model cannot text a number it invented.
    const safeRecords = getSafeSenders();
    if (safeRecords.length === 0) {
      content = 'iMessage was NOT sent - no safe senders are configured on this server. Add one in Settings → Channels → iMessage Bridge, then try again.';
      isError = true;
      auditLog(agentId, 'imessage_send', recipient ?? '(no recipient)', 'error', 'no safe senders');
      return { content, isError };
    }

    // A send with no recipient NEVER falls back to this turn's counterparty (a wrong
    // fallback sends owner-meant words to a contact). The executor refuses first; this
    // guard keeps a direct call honest and names the turn addressee so the agent picks
    // the person knowingly.
    if (!recipient) {
      const refused = refuseSendWithNoRecipient(agentId, 'imessage_send', args, '');
      auditLog(agentId, 'imessage_send', '(no recipient)', 'error', 'no recipient named');
      return { content: refused?.content ?? 'iMessage NOT sent - name the recipient.', isError: true };
    } else {
      const match = findSafeSenderByAddress(safeRecords, recipient);
      if (!match) {
        const valid = reachablePeople(agentId, 'imessage_send');
        content =
          `iMessage NOT sent - recipient "${recipient}" is not on the safe-sender allowlist. ` +
          (valid ? `Valid recipients on this server: ${valid}. ` : '') +
          `If you meant to reply to the person who just messaged you, just write your reply: the engine delivers it. To text someone, name them in recipient. ` +
          `If you need to text someone new, the owner has to add them in Settings → Channels → iMessage Bridge first.`;
        isError = true;
        auditLog(agentId, 'imessage_send', recipient, 'denied', 'recipient not in allowlist');
        return { content, isError };
      }
      recipient = match.address; // canonicalize formatting
    }

    const recipientRecord = findSafeSenderByAddress(safeRecords, recipient);

    // The owner-only tier is asked here, not at a declared gate: it needs the RESOLVED recipient.
    const outside = refuseOutsideGrant(agentId, 'imessage', recipientRecord ?? { address: recipient, name: recipient });
    if (outside) {
      auditLog(agentId, 'imessage_send', recipient, 'denied', 'channel tier is owner-only; recipient is not the owner');
      return { content: outside, isError: true, errorCode: 'PERMISSION_DENIED' as ToolErrorCode };
    }

    // The transport check MUST come after the permission checks: a dead bridge would
    // answer "transport down" to a request that was never allowed, masking the permission.
    // Fail loudly when the bridge is OFF: never let the agent claim delivery that failed.
    // The fallback alternative is READ from live config at the moment of refusal; never
    // prescribe the dashboard chat while SMS is live and approved on the same box.
    const bridgeStatus = getIMBridgeStatus();
    if (!bridgeStatus.running) {
      const sms = getSmsReachability();
      const texting = reachablePeople(agentId, 'sms_send');
      // On a routed turn the written reply goes to that person on their own channel.
      const route = routedReplyWords(agentId);
      content =
        'iMessage bridge is currently disabled, so this message was NOT sent. ' +
        (sms.live && mayUseChannel(agentId, 'sms')
          ? `SMS IS live on this server${texting ? ` (approved: ${texting})` : ''}: send it with `
            + (route ? `sms_send instead. If that fails too, ${route.where}. ` : 'sms_send instead. Only if that fails too should you tell the user and answer in '
            + 'the dashboard chat. ')
          : (route ? `${route.down} ` : 'Tell the user that iMessage is turned off on this server and respond to them in the dashboard chat instead. ')) +
        'To re-enable iMessage delivery, the user can start it from Settings → Channels → iMessage Bridge.';
      isError = true;
      auditLog(agentId, 'imessage_send', recipient ?? '(no recipient)', 'denied', 'bridge disabled');
      return { content, isError };
    }

    // No channel-context guard by design: the engine must not second-guess an explicit
    // imessage_send. The default-channel hint is a HARD RULE in the tool description.

    // The words that would go, cleaned as every iMessage text is; with none and no file there is nothing to send.
    const words = sanitizeForIMessage(message);
    if (!words.trim() && attachmentPaths.length === 0) {
      auditLog(agentId, 'imessage_send', recipient, 'error', 'empty message and no attachment');
      return { content: 'iMessage NOT sent - the message is empty and names no attachment. Write the words to send, or pass a file.', isError: true };
    }

    // Pre-flight: fail fast on any missing file before bytes go over the wire;
    // a partial send leaves the recipient a fragment the agent can't account for.
    if (attachmentPaths.length > 0) {
      for (const p of attachmentPaths) {
        if (!p.startsWith('/')) {
          content = `iMessage NOT sent - attachment path "${p}" must be absolute (start with /). Use the full local path.`;
          isError = true;
          auditLog(agentId, 'imessage_send', recipient, 'error', 'relative attachment path');
          break;
        }
        if (!effectFs.existsSync(p)) {
          content = `iMessage NOT sent - attachment file not found at "${p}". Verify the path or re-create the file.`;
          isError = true;
          auditLog(agentId, 'imessage_send', recipient, 'error', `missing attachment: ${p}`);
          break;
        }
        try {
          const stat = effectFs.statSync(p);
          if (!stat.isFile()) {
            content = `iMessage NOT sent - attachment "${p}" is not a regular file (is it a directory?).`;
            isError = true;
            auditLog(agentId, 'imessage_send', recipient, 'error', `non-file attachment: ${p}`);
            break;
          }
          if (stat.size > MAX_IMESSAGE_FILE_BYTES) {
            const mb = (stat.size / 1024 / 1024).toFixed(1);
            content = `iMessage NOT sent - attachment "${p}" is ${mb}MB, which exceeds iMessage's ~100MB per-file limit. Use share_publicly or upload to a cloud drive and send the link instead.`;
            isError = true;
            auditLog(agentId, 'imessage_send', recipient, 'error', `attachment too large: ${p} ${mb}MB`);
            break;
          }
        } catch (err) {
          content = `iMessage NOT sent - cannot stat attachment "${p}": ${err instanceof Error ? err.message : String(err)}`;
          isError = true;
          auditLog(agentId, 'imessage_send', recipient, 'error', `stat error: ${p}`);
          break;
        }
      }
      if (isError) return { content, isError };
    }

    // The agent's own send, bound to its Stop.
    const sendsFrom = Date.now();
    const result = await sendIMessageWithAttachments(recipient, words.trim() ? message : '', attachmentPaths, { agentId });
    const held = result.heldFiles ?? [];
    for (const file of held) followUpload(agentId, recipient, file, sendsFrom);
    const failed = result.failedFiles.filter((f) => !held.includes(f));
    const gone = [...result.sentFiles, ...held];
    const failedWhy = result.fileWhy ? ` - ${result.fileWhy}` : '';
    const heldNote = held.length > 0 ? ` (still uploading in Messages, not delivered yet: ${held.join(', ')}; do not send again)` : '';
    if (held.length > 0 && !result.textSent && result.sentFiles.length === 0) {
      content = `iMessage NOT confirmed - nothing is delivered yet${heldNote}. Check Messages later before sending anything again.`
        + (failed.length > 0 ? ` Not sent at all: ${failed.join(', ')}${failedWhy}.` : '');
      auditLog(agentId, 'imessage_send', recipient, 'error', 'files still uploading');
      showSentFiles(agentId, callId, gone);
      return { content, isError: true, goneFiles: gone };
    }
    if (!result.ok && result.sentFiles.length === 0 && !result.textSent) {
      const route = routedReplyWords(agentId);
      // A send whose helper stopped answering is not a send that certainly failed: saying nothing went out would
      // push the agent to text the same words a second time. The words the turn's reply would add all claim the
      // text did not go, so this answer stands on its own.
      content = result.textWhy === STOP_DETAIL['not-started'] ? `${NOTHING_RAN} iMessage NOT sent: the owner pressed Stop while it waited its turn. Neither words nor files went out.`
        : result.textTimedOut
        ? 'iMessage NOT confirmed - the send ended at its time limit and was not sent again, so the text may already have gone. Check Messages, or ask the user, before sending the same words again.'
          + (attachmentPaths.length > 0 ? ' None of the files were tried: once you have checked Messages, send them on their own.' : '')
        : (result.fileWhy ? `iMessage NOT sent - nothing went out. The file was not sent: ${result.fileWhy}. `
          : result.textWhy ? `iMessage NOT sent - nothing went out. The words were not sent: ${result.textWhy}. `
          : 'iMessage NOT sent - nothing went out. Either neither the imsg CLI nor AppleScript could deliver it, or the owner pressed Stop. ') +
        (route ? `${route.failed}` : 'Tell the user the message did not go through, and respond in the dashboard chat instead.') +
        (result.fileWhy || result.textWhy ? '' : ' The user can check System Settings - Privacy & Security - Automation to grant Messages access if AppleScript is the issue.');
      isError = true;
      auditLog(agentId, 'imessage_send', recipient, 'error', 'send returned false');
      return { content, isError };
    }

    // Loud recipient-switch note: an inbound-from-A, send-to-B switch must show in the log.
    const recipientLabel = recipientRecord
      ? `${recipientRecord.name} (${recipientRecord.address})`
      : recipient;
    // "0/N attachment(s)" reads as a successful send, so say plainly when files did not go.
    const failedNote = (failed.length > 0 ? ` (failed: ${failed.join(', ')}${failedWhy})` : '') + heldNote;
    const attachSummary = attachmentPaths.length === 0 ? ''
      : result.sentFiles.length === 0 && failed.length === 0
        ? ` as text only so far${heldNote}`
      : result.sentFiles.length === 0
        ? ` as text only - NONE of the ${attachmentPaths.length} attachment(s) went out${failedNote}. Tell the recipient the files did not arrive, or send a link instead`
        : ` with ${result.sentFiles.length}/${attachmentPaths.length} attachment(s)${failedNote}`;
    // Audit captures the sharing context (level, reply vs switch) for later review.
    const auditDetailParts: string[] = [
      `Sent ${message.length} chars`,
    ];
    if (attachmentPaths.length > 0) {
      auditDetailParts.push(`+ ${result.sentFiles.length}/${attachmentPaths.length} attachments`);
    }
    if (recipientRecord) {
      auditDetailParts.push(`recipientLevel=${recipientRecord.sharing_level}`);
    }
    // The executor adds the recipient note to the tool result, for every channel.
    auditDetailParts.push(turnContext(agentId)?.address?.kind === 'person' ? 'turn-has-addressee' : 'proactive');
    auditLog(agentId, 'imessage_send', recipient, 'success', auditDetailParts.join(' | '));
    // iMessage is unverifiable (no provider id exists): write a tier-3 exit-code receipt
    // so nothing pretends delivery was confirmed. skipAudit: the rich audit row above is it.
    writeToolReceipt({ agentId, tool: 'imessage_send', tier: 3, verified: false, basis: 'exit-code', recipient, sentText: message, detail: { textSent: result.textSent, attachmentsSent: result.sentFiles.length }, skipAudit: true });
    if (gone.length > 0) showSentFiles(agentId, callId, gone);
    content = `iMessage sent to ${recipientLabel}${attachSummary}.`;
    return { content, isError, goneFiles: gone, ...(result.failedFiles.length > 0 ? { missedFile: true as const } : {}) };
  },

  async "share_publicly"({ agentId, args }) {
    let content = '';
    let isError = false;
    const sourcePath = (args.source_path as string | undefined)?.trim();
    const entryFilename = (args.entry_filename as string | undefined)?.trim() || undefined;
    if (!sourcePath) {
      content = 'Error: source_path is required.';
      isError = true;
      return { content, isError };
    }
    // share_publicly mints an unauthenticated URL, so guard the path before publishing.
    const publishGuard = await sharePathGuard('share_publicly', sourcePath);
    if (!publishGuard.allowed) {
      auditLog(agentId, 'share_publicly', publishGuard.absPath, 'denied', publishGuard.reason);
      content = publishGuard.blockedMessage ?? permissionDeniedMessage(publishGuard.reason, agentId);
      isError = true;
      return { content, isError, errorCode: 'PERMISSION_DENIED' };
    }
    try {
      // Publish the guard-approved absPath (the guard expanded `~`; createPublicShare
      // only accepts absolutes), never the raw source_path.
      // A page or a folder carries only the files its publisher may open (the main agent may open them all).
      const mayOpen = (assetPath: string): boolean => checkPermission(agentId, { type: 'file_read', path: assetPath }).allowed;
      const result = createPublicShare({ sourcePath: publishGuard.absPath, entryFilename, mayOpen });
      auditLog(agentId, 'share_publicly', publishGuard.absPath, 'success', `Slug ${result.slug}, base ${result.baseSource}`);
      queueLinkArtifact(agentId, publishGuard.absPath, { url: result.url });
      const tunnelLine = linkReach(result.url);
      let assetLine = '';
      if (result.inlinedAssets) {
        const { copied, files, skipped, notFound, warnings } = result.inlinedAssets;
        const total = copied + skipped + notFound;
        if (total > 0) {
          const parts: string[] = [`${copied} copied`];
          if (skipped > 0) parts.push(`${skipped} skipped`);
          if (notFound > 0) parts.push(`${notFound} missing on disk`);
          assetLine = `\n\nLinked assets: ${parts.join(', ')}.`;
          if (files.length > 0) assetLine += `\nNow public with the page:\n  - ${files.join('\n  - ')}`;
          if (notFound > 0) {
            assetLine += ` Pages with missing images will render with broken thumbnails, re-check that the source HTML's references point at files that actually exist before re-sharing.`;
          }
          if (warnings.length > 0) {
            const shown = warnings.slice(0, 5);
            assetLine += `\nWarnings:\n  - ${shown.join('\n  - ')}`;
            if (warnings.length > shown.length) {
              assetLine += `\n  - …and ${warnings.length - shown.length} more`;
            }
          }
        }
      }
      if (result.leftOut.length > 0) {
        const more = result.leftOut.length > 5 ? `\n  - …and ${result.leftOut.length - 5} more` : '';
        assetLine = `\n\nLeft out, you may not open them:\n  - ${result.leftOut.slice(0, 5).join('\n  - ')}${more}`;
      }
      content = `Public URL: ${result.url}\n\n${tunnelLine}${assetLine}`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      auditLog(agentId, 'share_publicly', publishGuard.absPath, 'error', msg);
      content = `Error sharing file: ${msg}`;
      isError = true;
    }
    return { content, isError };
  },

  async "sms_send"({ agentId, args }) {
    let content = '';
    let isError = false;
    if (!mayUseChannel(agentId, 'sms')) {
      content = NO_CHANNEL_GRANT;
      isError = true;
      auditLog(agentId, 'sms_send', null, 'denied', 'no grant for sms');
      return { content, isError };
    }
    const body = typeof args.body === 'string' ? withoutLocalLinks(args.body) : '';
    const result = await executeSmsSend({
      to: args.to as string,
      body,
      from: args.from as string | undefined,
    }, agentId);
    content = result.message;
    isError = !result.ok;
    if (result.ok) {
      // The receipt writer emits the single provenance audit row (SID as provider id),
      // so don't double-write an audit row here. A 2xx with no SID cannot be confirmed.
      if (!result.sid) {
        writeToolReceipt({ agentId, tool: 'sms_send', tier: 1, verified: false, basis: 'http-status', recipient: args.to as string, sentText: body, detail: { anomaly: 'sms send ok but no Twilio SID' } });
        content = `Error: the SMS to ${args.to} was accepted but Twilio returned no message SID, so it could not be verified. It may still have been delivered: verify whether it went out (check the thread/recipient) BEFORE any re-send; do not blindly retry.`;
        isError = true;
      } else {
        writeToolReceipt({ agentId, tool: 'sms_send', tier: 1, verified: true, basis: 'provider-id', providerId: result.sid, recipient: args.to as string, sentText: body, detail: { status: 'sent' } });
      }
    } else {
      auditLog(agentId, 'sms_send', args.to as string, 'error', result.message.slice(0, 200));
    }
    return { content, isError };
  },

  async "voice_call"({ agentId, args }) {
    let content = '';
    let isError = false;
    if (!mayUseChannel(agentId, 'voice')) {
      content = NO_CHANNEL_GRANT;
      isError = true;
      auditLog(agentId, 'voice_call', null, 'denied', 'no grant for voice');
      return { content, isError };
    }
    const { executeVoiceCall } = await import('../../../twilio/voice-outbound.js');
    const result = await executeVoiceCall({
      to: args.to as string,
      opening_message: args.opening_message as string | undefined,
      purpose: args.purpose as string | undefined,
      from: args.from as string | undefined, agentId, // so the owner's Stop can abort it
    });
    content = result.message;
    isError = !result.ok;
    if (result.ok) {
      // The receipt row is the audit row; no call SID means unverifiable, so fail.
      if (!result.callSid) {
        writeToolReceipt({ agentId, tool: 'voice_call', tier: 1, verified: false, basis: 'http-status', recipient: args.to as string, detail: { anomaly: 'voice call ok but no Twilio call SID' } });
        content = `Error: the call to ${args.to} was accepted but Twilio returned no call SID, so it could not be verified. The call may still have been placed: verify it did not go through BEFORE dialing again; do not blindly retry.`;
        isError = true;
      } else {
        writeToolReceipt({ agentId, tool: 'voice_call', tier: 1, verified: true, basis: 'provider-id', providerId: result.callSid, recipient: args.to as string, detail: { status: 'placed' } });
      }
    } else {
      auditLog(agentId, 'voice_call', args.to as string, 'error', result.callSid ?? '(no sid)');
    }
    return { content, isError };
  },

  async "voice_call_end"({ agentId, args }) {
    let content = '';
    let isError = false;
    if (!mayUseChannel(agentId, 'voice')) {
      content = NO_CHANNEL_GRANT;
      isError = true;
      return { content, isError };
    }
    const { executeVoiceCallEnd } = await import('../../../twilio/voice-outbound.js');
    const r = executeVoiceCallEnd({ call_id: args.call_id as string, reason: args.reason as string | undefined });
    content = r.message;
    isError = !r.ok;
    return { content, isError };
  },

  async "voice_call_status"({ agentId, args }) {
    let content = '';
    let isError = false;
    if (!mayUseChannel(agentId, 'voice')) {
      content = NO_CHANNEL_GRANT;
      isError = true;
      return { content, isError };
    }
    const { executeVoiceCallStatus } = await import('../../../twilio/voice-outbound.js');
    const r = executeVoiceCallStatus({ call_id: args.call_id as string | undefined });
    content = r.message;
    isError = false;
    return { content, isError };
  },

  async "raise"({ agentId, args }) {
    return checkRaise(agentId, args);
  },

};
