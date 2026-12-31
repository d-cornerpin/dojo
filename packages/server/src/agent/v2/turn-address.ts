// The turn's address: who this turn talks to and where its written reply lands, computed once at preflight.
// Delivery, the agent's notes and every engine text naming a recipient read this value; none recompute it.

import type { Channel, Relation } from '@dojo/shared';
import type { TurnCounterparty } from './counterparty.js';
import type { InboundChannel } from './inbound-channel.js';
import type { ChannelInboundContext } from './state.js';
import type { ReplyDestination } from './reply-destination.js';
import { turnContext } from '../turn-context.js';

export interface TurnAddress {
  /** person = a human; agent = an A2A peer; engine = a scheduler/tracker event; notification = nobody. */
  readonly kind: 'person' | 'agent' | 'engine' | 'notification';
  readonly name: string;
  readonly relation: Relation;
  readonly isOwner: boolean;
  readonly senderId: string | null;
  readonly threadId: string | null;
  readonly inboundChannel: Channel;
  /** The channel the inbound binds delivery to; restored from the original turn on a continuation. */
  readonly boundChannel: InboundChannel;
  /** The inbound's reply-routing context (chat id, sms numbers), restored the same way. */
  readonly inboundContext: ChannelInboundContext | null;
  /** Projected landing: `dashboard` on agent and notification turns; engine turns get the real channel. */
  readonly deliveryChannel: ReplyDestination;
  /** The reply leaves the dashboard on a routed channel (person turns only). */
  readonly routed: boolean;
  /** Only the primary agent's reply is auto-routed; a sub-agent's stays in the dashboard. */
  readonly autoRoutes: boolean;
}

export interface ComputeTurnAddressInput {
  counterparty: TurnCounterparty;
  isEngineTurn: boolean;
  isNotificationTurn: boolean;
  /** Null on a wake with no trigger and no request row. */
  inboundChannel: InboundChannel;
  inboundContext: ChannelInboundContext | null;
  autoRoutes: boolean;
}

/** Where the written reply goes: a routed inbound (voice included, which is spoken back) is answered on the
 *  channel it arrived on, whatever presence says; everything else stays in the dashboard. */
export function resolveDeliveryChannel(addr: Pick<TurnAddress, 'kind' | 'boundChannel' | 'autoRoutes'>): ReplyDestination {
  if (addr.kind === 'agent' || addr.kind === 'notification' || !addr.autoRoutes) return 'dashboard';
  return addr.boundChannel ?? 'dashboard';
}

const TEXT_CHANNELS = ['imessage', 'sms', 'email', 'teams'] as const;
/** A reply on this channel leaves as a message, when the turn ends; a dashboard or a caller has it as it is written. */
export const isTextChannel = (d: ReplyDestination | undefined): d is typeof TEXT_CHANNELS[number] => (TEXT_CHANNELS as readonly unknown[]).includes(d);

const ROUTED: ReadonlySet<ReplyDestination> = new Set([...TEXT_CHANNELS, 'phone']);

export function computeTurnAddress(input: ComputeTurnAddressInput): TurnAddress {
  const { counterparty: cp } = input;
  const kind: TurnAddress['kind'] = input.isNotificationTurn ? 'notification'
    : input.isEngineTurn ? 'engine'
    : cp.kind === 'agent' ? 'agent'
    : 'person';
  const isOwner = kind === 'person' && cp.kind === 'user' && cp.relation === 'owner';

  const boundChannel: InboundChannel = input.inboundChannel ?? null;
  const inboundContext = input.inboundContext ?? null;

  // An engine turn's text is delivered like the owner's, so it gets the real channel.
  const deliveryChannel = resolveDeliveryChannel({ kind, boundChannel, autoRoutes: input.autoRoutes });

  return {
    kind,
    name: cp.name,
    relation: cp.relation,
    isOwner,
    senderId: cp.senderId,
    threadId: cp.threadId,
    inboundChannel: cp.channel,
    boundChannel,
    inboundContext,
    deliveryChannel,
    routed: kind === 'person' && ROUTED.has(deliveryChannel),
    autoRoutes: input.autoRoutes,
  };
}

// One place names a channel in the agent's turn text: the header and every other reply line read this.
const DELIVERY_LABEL: Record<string, string> = {
  dashboard: 'the dashboard chat',
  imessage: 'iMessage',
  teams: 'Microsoft Teams',
  sms: 'SMS',
  email: 'email',
  phone: 'a live phone call',
  voice: 'voice (spoken aloud)',
  a2a: 'agent-to-agent (A2A)',
  engine: 'the engine',
};

export function deliveryLabel(channel: string): string {
  return DELIVERY_LABEL[channel] ?? channel;
}

export function relationWords(relation: Relation): string {
  switch (relation) {
    case 'owner': return 'your primary user';
    case 'known_contact': return 'a known contact';
    case 'third_party': return 'an unknown / third-party sender, be cautious about what you share';
    case 'agent': return 'another agent';
    case 'engine': return 'the engine';
  }
}

/** The line re-sent at the tail of every model call, after the cache breakpoint; routed replies only. */
export function renderTailRestatement(addr: TurnAddress | null | undefined): string | null {
  if (!addr || !addr.routed) return null;
  return `[Reply goes to ${addr.name} by ${deliveryLabel(addr.deliveryChannel)}.]`;
}

/** The turn answers a person who is not the owner. What the agent shows is for the owner, so it does not go with that reply. */
export const answersAContact = (who: { relation: Relation }): boolean => who.relation === 'known_contact' || who.relation === 'third_party';

/** Plain words for "who is this turn talking to", for engine texts and tool results. */
export function describeAddressee(addr: TurnAddress | null | undefined): string {
  if (!addr) return 'the person this turn is talking to';
  switch (addr.kind) {
    case 'person': return `${addr.name} (${addr.isOwner ? 'your primary user' : relationWords(addr.relation)}) by ${deliveryLabel(addr.deliveryChannel)}`;
    case 'agent': return `${addr.name} (another agent)`;
    case 'engine': return 'nobody (this turn was started by an engine event)';
    case 'notification': return 'nobody (this turn was started by a notification)';
  }
}


// Engine texts take recipient and reply-route words from these readers, never as literals.

/** The current turn's address (undefined outside a turn, or before preflight has run). */
export function currentAddress(agentId: string): TurnAddress | undefined {
  return turnContext(agentId)?.address;
}

/** Whether this turn came in on a live phone call. The one answer to that question. */
export function onCall(agentId: string): boolean {
  return currentAddress(agentId)?.inboundChannel === 'phone';
}

/** The delivery channel in words; the dashboard wording when there is no address. */
export function replyChannelWords(addr: TurnAddress | undefined): string {
  return deliveryLabel(addr?.deliveryChannel ?? 'dashboard');
}

/** How to hand the person the file itself on this address's channel: only the dashboard shows a path as a file. */
export function fileHandoverWords(addr: TurnAddress | undefined): string {
  if (!addr || addr.deliveryChannel === 'dashboard') return 'send the path. ';
  if (addr.deliveryChannel === 'imessage') {
    return `send them with the file in one imessage_send to ${addr.senderId ?? 'the person you are answering'}, the file's path in attachments. `;
  }
  // A web address is never read aloud, and only the owner is offered a text during a call.
  if (addr.deliveryChannel === 'phone') return addr.isOwner ? 'offer to text it. ' : 'say in a few words what it is. ';
  return 'give its link from share_file. ';
}

/** What a result says of a document it opened in the canvas when the reply leaves on a text or a call, where the
 *  person may have no dashboard open; null when they have it in front of them. */
export function unseenCanvasWords(addr: TurnAddress | undefined): string | null {
  if (!addr || !ROUTED.has(addr.deliveryChannel)) return null;
  return `The person is reached by ${deliveryLabel(addr.deliveryChannel)} and may have no dashboard open: do not tell them it is on their screen. `
    + `Give them what it says in your reply, or reply in a few lines and ${fileHandoverWords(addr).trimEnd()}`;
}

/** The addressee's name on a person turn, else "the user"; `cap` starts a sentence. */
export function userWords(addr: TurnAddress | undefined, cap = false): string {
  if (addr?.kind === 'person') return addr.name;
  return cap ? 'The user' : 'the user';
}

