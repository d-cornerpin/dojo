// Three rules for the tools that reach a person (iMessage, SMS, email, Teams, phone; rule 3 also invitations and shares):
// 1. A send with no recipient never runs and never falls back to the addressee; the refusal
//    names who the turn talks to and the people the tool can reach.
// 2. A sent note names who received it and whether that is this turn's addressee.
// 3. On a look, a turn nobody started, a send that can reach anyone but the owner never runs.
// The first two read the turn's address (turn-address.ts); A2A is not here, send_to_agent names its peer.

import type { ChannelKind, ToolResult } from '@dojo/shared';
import { outboundChannelForTool, outboundRecipientForTool } from './outbound.js';
import { describeAddressee, deliveryLabel, currentAddress, type TurnAddress } from './turn-address.js';
import { resolveRecipientDisplay } from '../../contacts/resolve-recipient.js';
import { addressesMatch } from '../../services/safe-senders.js';
import { isOwnerOn } from '../../services/owner-on.js';
import { getSafeSenders } from '../../services/imessage-bridge.js';
import { getSmsReachability } from '../../services/capability-registry.js';
import { NOTHING_RAN } from '../engine-lines.js';
import { getOwnerName } from '../../config/platform.js';
import { onALook } from '../../services/look/state.js';
import { sendReachedOwner } from '../../services/owner-now.js';
import { sendRecipientsOf } from '../../work/ledger-store.js';
import { effectsFor } from '../tools/registry.js';
import { mayUseChannel, mayReachOthersOn } from '../access/read.js';
import { getTwilioSmsSafeSenders } from '../../services/channel-safe-senders.js';
import { turnContext } from '../turn-context.js';
import { getDb } from '../../db/connection.js';

/** The send tools whose recipient is a plain argument, with the argument names that carry it. */
const RECIPIENT_ARGS: Readonly<Record<string, readonly string[]>> = {
  imessage_send: ['recipient', 'to', 'handle'],
  sms_send: ['to', 'number', 'recipient'],
  gmail_send: ['to'],
  outlook_send: ['to'],
};

function baseName(name: string): string {
  return name.startsWith('user_') ? name.slice('user_'.length) : name;
}

function namedRecipient(name: string, args: Record<string, unknown> | undefined): boolean {
  const keys = RECIPIENT_ARGS[baseName(name)];
  if (!keys) return true;
  return keys.some((k) => {
    const v = args?.[k];
    return Array.isArray(v) ? v.length > 0 : typeof v === 'string' && v.trim() !== '';
  });
}

// Rule 1: the refusal to hand back instead of running the send, or null when the call
// names a recipient (or is not a send tool with a plain recipient argument).
export function refuseSendWithNoRecipient(
  agentId: string,
  toolName: string,
  args: Record<string, unknown> | undefined,
  toolCallId: string,
): ToolResult | null {
  const base = baseName(toolName);
  if (!(base in RECIPIENT_ARGS) || namedRecipient(base, args)) return null;
  const addr = currentAddress(agentId);
  const talkingTo = describeAddressee(addr) + (addr?.kind === 'person' && addr.senderId ? ` (address ${addr.senderId})` : '');
  const list = reachablePeople(agentId, base);
  const content =
    `${NOTHING_RAN} ${toolName} needs a recipient, and it never defaults to the person this turn is talking to. ` +
    `This turn is talking to: ${talkingTo}. ` +
    (list ? `People you can reach with ${base}: ${list}. ` : '') +
    `Call again with the recipient set to the address of the person this message is for.`;
  return { toolCallId, name: toolName, content, isError: true };
}

/** The people this agent may reach with this send tool, as `Name <address>`: its channel grant decides, and an
 *  owner-only grant names the owner alone. '' with no grant, or for a tool with no list. */
export function reachablePeople(agentId: string, base: string): string {
  const channel = base === 'imessage_send' ? 'imessage' : base === 'sms_send' ? 'sms' : null;
  if (channel === null) return '';
  try {
    if (!mayUseChannel(agentId, channel) || (channel === 'sms' && !getSmsReachability().live)) return '';
    const others = mayReachOthersOn(agentId, channel);
    if (channel === 'imessage') {
      return getSafeSenders().filter((x) => others || x.is_primary)
        .map((x) => `${x.name} <${x.address}>${x.is_primary ? ' [the owner]' : ''}`).join(', ');
    }
    return getTwilioSmsSafeSenders().filter((x) => others || isOwnerOn('sms', x.address))
      .map((x) => `${x.name} <${x.address}>`).join(', ');
  } catch { return ''; /* no list is better than a failed refusal */ }
}

/** Every address in these recipient arguments: lists and comma lists taken apart, the name before an <address> dropped. */
export const addressesIn = (values: unknown[]): string[] =>
  values.flat().filter((v): v is string => typeof v === 'string').flatMap((v) => v.split(/[,;]/))
    .map((p) => (/<([^>]+)>/.exec(p)?.[1] ?? p).trim()).filter((p) => p !== '');

/** Google and Microsoft may tell an event's guests by themselves, and the call does not say whether the event has any. */
const MAY_TELL_GUESTS = /^(user_)?calendar_(respond_invite|update|delete)(_ms)?$/;

// Rule 3: the answer to a look's call that can reach anyone but the owner, or null when the call may run.
export function refuseSendOnALook(agentId: string, name: string, args: Record<string, unknown>): string | null {
  if (!onALook(agentId)) return null;
  const channel = outboundChannelForTool(name), effects = effectsFor(name) ?? [], declared = sendRecipientsOf(args, effects);
  // A reply goes to whoever wrote, whom the call does not name; a Teams chat is named by its id.
  const unnamed = MAY_TELL_GUESTS.test(name) || (channel !== 'teams' && effects.some((e) => e.kind === 'send' && e.from.startsWith('derived:')));
  if (channel === null && declared === undefined && !unnamed) return null;
  const toOwner = sendReachedOwner();
  const others = addressesIn([channel && outboundRecipientForTool(name, args), declared, args.cc, args.bcc]).filter((a) => !toOwner(channel ?? 'email', a));
  if (!unnamed && others.length === 0) return null;
  const owner = getOwnerName();
  return `${NOTHING_RAN} This turn is a look, on which you write only to ${owner}, and this call can reach ${[...new Set(others)].join(', ') || 'someone else'}. `
    + `Tell ${owner} what you would send, to whom and why, and send it when ${owner} says so.`;
}

function sameAsAddressee(addr: TurnAddress, channel: string, recipient: string): boolean {
  if (addr.kind !== 'person') return false;
  if (channel === 'teams') return !!addr.inboundContext?.chatId && addr.inboundContext.chatId === recipient;
  if (addr.senderId && addressesMatch(addr.senderId, recipient)) return true;
  // The owner has no address of their own on the dashboard: each channel's own owner rule decides, never a name.
  return addr.isOwner && isOwnerOn(channel, recipient);
}

/** The send names a recipient who is not the person this turn talks to. */
export function sendsToAnotherPerson(agentId: string, toolName: string, args: Record<string, unknown> | undefined): boolean {
  const channel = outboundChannelForTool(toolName), raw = outboundRecipientForTool(toolName, args), addr = currentAddress(agentId);
  if (channel === null || !raw) return false;
  if (addr?.kind === 'person') return !sameAsAddressee(addr, channel, raw);
  // A turn no person started (a due promise) still carries a person's conversation: a send to somebody else is not
  // theirs. The owner is the owner at any of their addresses. A Teams chat is named by its id, never by its person.
  const held = turnContext(agentId)?.root?.conversationId;
  if (!held || channel === 'teams') return false;
  const root = getDb().prepare('SELECT channel, counterparty_id AS id FROM conversations WHERE id = ?').get(held) as { channel: string; id: string | null } | undefined;
  if (!root?.id || addressesMatch(root.id, raw)) return false;
  const ownersRoot = root.id === 'owner' || isOwnerOn(root.channel, root.id);
  return !(ownersRoot && isOwnerOn(channel, raw));
}

// Rule 2: the note on a successful send. Empty when the call named no recipient argument:
// gmail_reply, gmail_draft, outlook_reply and outlook_forward name their real To/Cc themselves, read
// back from the message or draft.
export function recipientNoteFor(
  agentId: string,
  toolName: string,
  args: Record<string, unknown> | undefined,
): string {
  const channel = outboundChannelForTool(toolName);
  if (channel === null) return '';
  const raw = outboundRecipientForTool(toolName, args);
  if (!raw) return '';
  const addr = currentAddress(agentId);
  let shown = raw;
  try { shown = resolveRecipientDisplay(channel as ChannelKind, raw); } catch { /* the raw handle is the honest fallback */ }
  const who = shown === raw ? raw : `${shown} (${raw})`;
  const sent = channel === 'phone' ? `Call placed to ${who}.` : `Sent to ${who} by ${deliveryLabel(channel as never)}.`;
  // Routed channels only: a turn whose reply stays in the dashboard needs no contrast.
  if (!addr || !addr.routed) return ` ${sent}`;
  if (sameAsAddressee(addr, channel, raw)) return ` ${sent} This is the person this turn is talking to.`;
  return ` ${sent} This is not the person this turn is talking to (${addr.name}); your written reply still goes to ${addr.name}.`;
}

// Where the agent's written words go on a failure result, from the turn's address. Null
// when the reply stays in the dashboard, where the dashboard wording is already true.
export function routedReplyWords(agentId: string): { name: string; where: string; down: string; failed: string } | null {
  const addr = currentAddress(agentId);
  if (addr?.kind !== 'person' || !addr.routed) return null;
  const name = addr.name;
  // When this turn's own reply goes by iMessage, a down bridge (or a failed send) stops that reply too.
  if (addr.deliveryChannel === 'imessage') {
    return {
      name,
      where: `your written reply will not reach ${name} by iMessage either; it stays in the dashboard chat`,
      down: `You cannot reach ${name} by iMessage right now, and your written reply will not reach them either; it stays in the dashboard chat.`,
      failed: `Your iMessage did not go through, and your written reply will not reach ${name} by iMessage either right now; it stays in the dashboard chat.`,
    };
  }
  const where = `your written reply this turn goes to ${name} by ${deliveryLabel(addr.deliveryChannel)}, so tell them there`;
  return { name, where, down: `Tell ${name} that iMessage is turned off on this server: ${where}.`, failed: `Tell ${name} the message did not go through (${where}).` };
}
