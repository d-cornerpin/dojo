// Capability registry: the single source of truth for what an agent can reach right now (channels and integration
// connection status). The per-turn prompt block and the channel_inspect tool both read these facts and only own
// their rendering, so their descriptions cannot drift. The tool surface stays in agent/tools/surface.ts.

import { isAnyGoogleAccountConnected } from '../google/auth.js';
import { listGoogleAccounts } from '../google/accounts.js';
import { isAnyMicrosoftAccountConnected } from '../microsoft/auth.js';
import { listMicrosoftAccounts } from '../microsoft/accounts.js';
import { isImessageConfigured } from './presence.js';
import { isIMBridgeRunning } from './imessage-bridge.js';
import { messagesReadNow } from './imessage-health.js';
import { getTwilioConfig } from '../twilio/auth.js';
import { getPlaudStatus } from '../plaud/auth.js';
import { githubStatus } from '../github/status.js';
import { getTwilioSmsSafeSenders } from './channel-safe-senders.js';
import { isThisMachineUrl } from '../agent/stream-patience.js';
import { readEmbeddingConfig } from '../memory/embedding-model.js';
import { getTunnelStatus, outsideBase } from './tunnel.js';
import { getSearchApiKey } from '../config/loader.js';
import { loadVoiceSettings } from '../voice/voice-settings.js';
import { getDb } from '../db/connection.js';

export interface MailboxCapability {
  provider: 'gmail' | 'outlook';
  id: string;
  slot: 'agent' | 'user';
  /** Account address; null when the slot is connected but unlabeled. */
  address: string | null;
  monitorInbound: boolean;
  sendOutbound: boolean;
}

export interface ChannelCapabilities {
  /** Connected mailboxes only (disconnected slots are reported via listIntegrationStatuses). */
  mailboxes: MailboxCapability[];
  /** `live`: configured, the bridge runs and the phone is readable, so texts go. */
  imessage: { configured: boolean; live: boolean };
  /** Teams needs a connected Entra-ID (work/school) Microsoft account. */
  teams: { available: boolean };
  twilio: {
    configured: boolean;
    enabled: boolean;
    smsEnabled: boolean;
    voiceEnabled: boolean;
    /** Voice can be placed right now: configured and the outside address up. */
    voiceLive: boolean;
    numbers: Array<{ number: string; label: string | null; isDefault: boolean }>;
  };
}

export interface IntegrationStatus {
  name: 'google' | 'microsoft' | 'plaud';
  /** Set up in config (user intent exists), regardless of token health. */
  configured: boolean;
  /** Live connection right now; false means tools of this family are filtered out. */
  connected: boolean;
}

export function getChannelCapabilities(): ChannelCapabilities {
  const mailboxes: MailboxCapability[] = [];

  // Every connected account of each kind is a mailbox, not only the first one.
  for (const [provider, list] of [['gmail', listGoogleAccounts], ['outlook', listMicrosoftAccounts]] as const) {
    for (const slot of ['agent', 'user'] as const) {
      try {
        for (const a of list(slot).filter((x) => x.connected)) {
          mailboxes.push({ provider, id: a.id, slot, address: a.email, monitorInbound: a.watchEmail, sendOutbound: a.sendEmail });
        }
      } catch { /* accounts unreadable */ }
    }
  }

  let imessageConfigured = false;
  let imessageLive = false;
  try {
    imessageConfigured = isImessageConfigured();
    imessageLive = imessageConfigured && isIMBridgeRunning() && messagesReadNow() !== false;
  } catch { /* bridge module unavailable */ }

  let teamsAvailable = false;
  try {
    teamsAvailable = listMicrosoftAccounts('agent').some((a) => a.connected && a.accountType === 'entra');
  } catch { /* account type unknown */ }

  let twilio: ChannelCapabilities['twilio'] = {
    configured: false, enabled: false, smsEnabled: false, voiceEnabled: false, voiceLive: false, numbers: [],
  };
  try {
    const cfg = getTwilioConfig();
    twilio = {
      configured: cfg.configured,
      enabled: cfg.enabled,
      smsEnabled: cfg.smsEnabled,
      voiceEnabled: cfg.voiceEnabled,
      // A call needs the outside address up; outsideBase is the one answer to that question.
      voiceLive: cfg.configured && cfg.enabled && cfg.voiceEnabled && cfg.numbers.length > 0 && outsideBase() !== null,
      numbers: cfg.numbers.map((n) => ({ number: n.number, label: n.label ?? null, isDefault: n.isDefault ?? false })),
    };
  } catch { /* twilio not configured */ }

  return { mailboxes, imessage: { configured: imessageConfigured, live: imessageLive }, teams: { available: teamsAvailable }, twilio };
}

// What a closed channel door may say next: the SMS fact lives here so the doors that offer it cannot drift,
// but the wording does not, since each door frames it for the caller it is refusing.

export interface SmsReachability {
  /** Enabled end to end AND at least one approved recipient, the only state in which `sms_send` delivers
   *  (twilio/sms-outbound.ts refuses enabled-with-nobody-approved). */
  live: boolean;
  /** Approved recipients, rendered "Name (+1555…)" where a name exists. */
  approved: string[];
}

/** Read at the moment of refusal, never asserted statically. */
export function getSmsReachability(): SmsReachability {
  try {
    const cfg = getTwilioConfig();
    if (!cfg.configured || !cfg.enabled || !cfg.smsEnabled) return { live: false, approved: [] };
    const approved = getTwilioSmsSafeSenders()
      .map((s) => (s.name ? `${s.name} (${s.address})` : s.address));
    return { live: approved.length > 0, approved };
  } catch {
    // An unreadable config is "not available", never a promise the sender cannot keep.
    return { live: false, approved: [] };
  }
}

/** The recipients clause, bounded so a long allowlist cannot run away with a door's text. */
export function describeSmsRecipients(r: SmsReachability, limit = 3): string {
  if (r.approved.length === 0) return '';
  const shown = r.approved.slice(0, limit).join(', ');
  const rest = r.approved.length - Math.min(limit, r.approved.length);
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}

/**
 * A channel the agent can RECEIVE on, and whether inbound is live right now. Published so an agent does not infer
 * incapability from the absence of a statement about a live channel. Deliberately not an `IntegrationStatus`:
 * that shape is token health (ledger, tool-name family) and a channel has none of it. `configured` gates
 * printing: a channel the owner never set up has no truth to publish.
 */
export interface ChannelStatus {
  name: 'imessage' | 'sms' | 'teams' | 'email';
  displayName: string;
  configured: boolean;
  /** Inbound arrives without the agent asking (a poller/webhook is live for it). */
  inboundLive: boolean;
}

/**
 * Every channel family in a fixed order (byte-deterministic), derived from `getChannelCapabilities()` so it
 * cannot drift from what the doors believe.
 */
export function listChannelStatuses(): ChannelStatus[] {
  const c = getChannelCapabilities();
  const inboundMailbox = c.mailboxes.some((m) => m.monitorInbound);
  return [
    { name: 'email', displayName: 'Email', configured: c.mailboxes.length > 0, inboundLive: inboundMailbox },
    { name: 'imessage', displayName: 'iMessage', configured: c.imessage.configured, inboundLive: c.imessage.live },
    { name: 'sms', displayName: 'SMS', configured: c.twilio.configured && c.twilio.smsEnabled, inboundLive: c.twilio.enabled && c.twilio.smsEnabled && outsideBase() !== null },
    { name: 'teams', displayName: 'Teams', configured: c.teams.available, inboundLive: c.teams.available },
  ];
}

export function listIntegrationStatuses(): IntegrationStatus[] {
  const statuses: IntegrationStatus[] = [];

  try {
    statuses.push({
      name: 'google',
      configured: listGoogleAccounts().some((a) => a.enabled),
      connected: isAnyGoogleAccountConnected('agent') || isAnyGoogleAccountConnected('user'),
    });
  } catch { /* module unavailable */ }

  try {
    statuses.push({
      name: 'microsoft',
      configured: listMicrosoftAccounts().some((a) => a.enabled),
      connected: isAnyMicrosoftAccountConnected('agent') || isAnyMicrosoftAccountConnected('user'),
    });
  } catch { /* module unavailable */ }

  try {
    const plaud = getPlaudStatus();
    statuses.push({
      name: 'plaud',
      // A past connection (recorded email/timestamp) is user intent: leave a reconnect breadcrumb when tokens lapse.
      configured: plaud.connected || plaud.email !== null || plaud.connectedAt !== null,
      connected: plaud.connected,
    });
  } catch { /* module unavailable */ }

  return statuses;
}

// Where the owner's data can leave this Mac right now (Settings, Security), in a fixed order. Each source is read
// on its own; a source that cannot be read adds nothing. Only names, addresses and the tunnel URL appear, never a key.

export interface DataExit { what: string; where: string }

export function whereDataLeaves(): DataExit[] {
  const exits: DataExit[] = [];
  const read = (add: () => DataExit[]): void => {
    try { exits.push(...add()); } catch { /* this source cannot be read; it adds nothing */ }
  };

  read(() => {
    const rows = getDb().prepare('SELECT p.name, p.type, p.base_url FROM providers p WHERE p.id != \'__system__\' AND EXISTS (SELECT 1 FROM models m WHERE m.provider_id = p.id AND m.is_enabled = 1) ORDER BY p.name').all() as Array<{ name: string; type: string; base_url: string | null }>;
    return rows.filter((p) => {
      return !((p.base_url !== null && isThisMachineUrl(p.base_url)) || (p.type === 'ollama' && p.base_url === null));
    }).map((p) => ({ what: 'Your conversations with agents on its models', where: p.name }));
  });

  read(() => {
    const c = getChannelCapabilities();
    const out: DataExit[] = c.mailboxes.map((m) => {
      const brand = m.provider === 'gmail' ? 'Google' : 'Microsoft';
      return { what: 'Mail, calendar and files', where: m.address ? `${m.address} (${brand})` : brand };
    });
    if (c.teams.available) out.push({ what: 'Teams messages read and sent', where: 'Microsoft Teams' });
    if (c.imessage.configured) out.push({ what: 'Texts sent and received', where: 'Apple (iMessage)' });
    if (c.twilio.enabled && (c.twilio.smsEnabled || c.twilio.voiceEnabled)) out.push({ what: 'Texts and calls', where: 'Twilio' });
    return out;
  });

  read(() => (getPlaudStatus().connected ? [{ what: 'Your recordings, to read their transcripts', where: 'Plaud' }] : []));

  read(() => { const g = githubStatus(); return g.connected ? [{ what: 'Problem reports you choose to post', where: g.login ? `GitHub (${g.login})` : 'GitHub' }] : []; });

  read(() => {
    return getTunnelStatus().enabled ? [{ what: 'Your dashboard and the links your agents share', where: outsideBase() ?? 'Cloudflare' }] : [];
  });

  read(() => (getSearchApiKey() ? [{ what: 'Search words', where: 'Brave Search' }] : []));

  read(() => (loadVoiceSettings().ttsEngine === 'cloud' ? [{ what: 'Spoken replies', where: 'Hume' }] : []));

  read(() => {
    const { baseUrl } = readEmbeddingConfig();
    if (isThisMachineUrl(baseUrl)) return [];
    return [{ what: 'Your memories, to index them for search', where: new URL(baseUrl).hostname }];
  });

  exits.push({ what: 'Web pages your agents open, and update checks', where: 'The internet' });
  return exits;
}
