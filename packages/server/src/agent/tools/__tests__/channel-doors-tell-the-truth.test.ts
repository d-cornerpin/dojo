// ════════════════════════════════════════════════════════════════════════════════
// UX-REPAIR ROUND 7 T29 — CHANNEL DOORS TELL THE TRUTH ABOUT ALTERNATIVES.
//
// THE RED, recorded at HEAD 3cafa8d, three doors, three strings:
//
//  1. imessage_send with the bridge down:
//       "iMessage bridge is currently disabled, so this message was NOT sent. Tell the user
//        that iMessage is turned off on this server and respond to them in the dashboard chat
//        instead. To re-enable iMessage delivery, the user can start it from Settings →
//        Channels (iMessage card)."
//     — prescribing the dashboard while `twilio_config` on the same box read
//       enabled=1, sms_enabled=1 and `twilio_sms_approved_senders` carried Householder at
//       +17075550100. Round-7 S3: the user asked for a text; no text was sent on any channel.
//
//  2. gate ladder row 7, for a sub-agent:
//       "Permission denied: only the primary agent can call imessage_send. Escalate to the
//        primary agent instead."
//     — true, and silent about which channel the escalation should be about.
//
//  3. the relay-refusal alert (`a2a-transport.ts`), which fired on a DASHBOARD-origin join:
//       "Heads up: I could not send that answer back on dashboard, so it is here on the
//        dashboard instead. only the primary agent may send on the owner's channels, and this
//        join belongs to another agent."   (message 0dc84832, 2026-08-11 00:38:27)
//     — about an answer that had delivered fine, and against the arm's own ⚠ comment.
//
// THE WALL IS NOT TOUCHED. Only its guidance is. Every clause below that widens anything has
// a control beside it that must still refuse.
// ════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('../../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-t29-channel-doors', 'dojo.db'),
  };
});

// The bridge is DOWN for every clause here — that is the door under test. Only the status
// reader is replaced; `parseSafeSenders` and the rest stay real, because the safe-sender
// reader the alternative depends on is one of its callers.
const bridgeRunning = { value: false };
vi.mock('../../../services/imessage-bridge.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../services/imessage-bridge.js')>();
  return {
    ...real,
    getIMBridgeStatus: () => ({
      running: bridgeRunning.value, enabled: true, connected: false,
      approvedSenders: [], safeSenders: [], lastSeenRowId: 0,
    }),
  };
});

import { runMigrations } from '../../../db/migrations.js';
import { gatesForCall } from '../gates.js';
import { getAccessGrants } from '../../access/read.js';
import { reachablePeople } from '../../v2/send-recipient.js';
import { commsHandlers } from '../cat/comms.js';
import { getSmsReachability, describeSmsRecipients } from '../../../services/capability-registry.js';
import { replyAddressFor } from '../../v2/channel-sender.js';
import { reloadApprovedSenders } from '../../../services/imessage-bridge.js';

const AGENT = 'sub-agent-1';
const db = (): Database.Database => mockDb.current!;

function enableTwilioSms(approved: Array<{ name: string; address: string }>): void {
  db().prepare(
    `INSERT OR REPLACE INTO twilio_config
       (id, account_sid, auth_token_ciphertext, enabled, sms_enabled, voice_enabled)
     VALUES (1, 'AC_test', 'ciphertext', 1, 1, 0)`,
  ).run();
  db().prepare(
    `INSERT OR REPLACE INTO config (key, value) VALUES ('twilio_sms_approved_senders', ?)`,
  ).run(JSON.stringify(approved.map((a) => ({ ...a, is_primary: false }))));
}

beforeEach(() => {
  const fresh = new Database(':memory:');
  fresh.pragma('foreign_keys = ON');
  mockDb.current = fresh;
  runMigrations();
  fresh.pragma('foreign_keys = ON');
  fresh.prepare(
    `INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Sub', 'idle', '1970-01-01')`,
  ).run(AGENT);
  bridgeRunning.value = false;
});

// ══════════════════════════════════════════════════════════════════════════════
// §1 — THE FACT. Read at the moment of refusal, never asserted statically.
// ══════════════════════════════════════════════════════════════════════════════
describe('SMS reachability is a live read, not a claim', () => {
  it('nothing configured: not live, nobody named', () => {
    expect(getSmsReachability()).toEqual({ live: false, approved: [] });
  });

  it('enabled AND approved: live, with the recipients named', () => {
    enableTwilioSms([{ name: 'Householder', address: '+17075550100' }]);
    const r = getSmsReachability();
    expect(r.live).toBe(true);
    expect(describeSmsRecipients(r)).toBe(`Householder (+17075550100)`);
  });

  it('enabled with NOBODY approved is NOT an alternative — the sender would refuse it', () => {
    enableTwilioSms([]);
    expect(getSmsReachability().live).toBe(false);
  });

  it('sms_enabled off is not live even with an allowlist', () => {
    enableTwilioSms([{ name: 'Householder', address: '+17075550100' }]);
    db().prepare('UPDATE twilio_config SET sms_enabled = 0 WHERE id = 1').run();
    expect(getSmsReachability().live).toBe(false);
  });

  it('a long allowlist cannot run away with a door\'s text', () => {
    enableTwilioSms([1, 2, 3, 4, 5].map((n) => ({ name: `P${n}`, address: `+1202555010${n}` })));
    expect(describeSmsRecipients(getSmsReachability())).toBe(
      'P1 (+12025550101), P2 (+12025550102), P3 (+12025550103) and 2 more');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// §2 — DOOR 1. The bridge-is-down refusal, driven through the real handler.
// ══════════════════════════════════════════════════════════════════════════════
describe('the imessage-disabled door', () => {
  const send = () => commsHandlers['imessage_send']!(
    { agentId: AGENT, args: { recipient: '+17075550100', message: 'hi' } } as never,
  );

  // UX-ACCESS A4 — THE FIXTURE GAINED AN APPROVED SENDER, AND THAT IS THE POINT.
  //
  // The bridge check used to be the FIRST statement in the handler, so a call
  // with no allowlist at all still read the bridge sentence. A4 moved it BELOW
  // the recipient resolution and the permission checks, because the exemplar
  // acceptance found a fact about the BOX masking a fact about PERMISSION: with
  // the bridge off, "iMessage the owner" and "iMessage someone else" came back
  // identical, and an agent that was not permitted to reach that person was
  // handed guidance to reach them on SMS instead.
  //
  // The requirement these two clauses hold is UNCHANGED and is re-stated here:
  // when the bridge is down, the refusal names `sms_send` FIRST if SMS is live
  // and the dashboard only as the fallback, and with nothing else live it is the
  // sentence HEAD shipped, byte for byte. What changed is that the call now has
  // to be one the door would otherwise have PERFORMED — which is the honest
  // precondition for "the transport was the only thing stopping it".
  beforeEach(() => {
    db().prepare(
      "INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)",
    ).run(JSON.stringify([{ name: 'Householder', address: '+17075550100', is_primary: true }]));
    reloadApprovedSenders();
  });

  const grantSms = (): void => {
    const g = getAccessGrants(AGENT);
    db().prepare('UPDATE agents SET permissions = ? WHERE id = ?')
      .run(JSON.stringify({ grants: { ...g, channels: { ...g.channels, master: true, sms: 'all' } } }), AGENT);
  };

  it('lists only the owner to an owner-only iMessage grant', async () => {
    db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)").run(JSON.stringify([
      { name: 'Householder', address: '+17075550100', is_primary: true }, { name: 'Patron', address: '+17075550111' },
    ]));
    reloadApprovedSenders();
    const g = getAccessGrants(AGENT);
    db().prepare('UPDATE agents SET permissions = ? WHERE id = ?')
      .run(JSON.stringify({ grants: { ...g, channels: { ...g.channels, master: true, imessage: 'owner' } } }), AGENT);
    const out = await commsHandlers['imessage_list_contacts']!({ agentId: AGENT } as never);
    expect(out.content).toContain('Householder');
    expect(out.content).not.toContain('Patron');
  });

  it('names no texting contacts while SMS is off', () => {
    grantSms();
    enableTwilioSms([{ name: 'Householder', address: '+17075550100' }]);
    db().prepare('UPDATE twilio_config SET sms_enabled = 0 WHERE id = 1').run();
    expect(reachablePeople(AGENT, 'sms_send')).toBe('');
  });

  it('names no SMS to an agent with no text grant', async () => {
    enableTwilioSms([{ name: 'Householder', address: '+17075550100' }]);
    const out = await send();
    expect(out.content).not.toContain('SMS IS live');
    expect(out.content).not.toContain('Householder');
  });

  it('names sms_send FIRST when SMS is live, with the dashboard as the last resort', async () => {
    grantSms();
    enableTwilioSms([{ name: 'Householder', address: '+17075550100' }]);
    const out = await send();
    expect(out.isError).toBe(true);
    expect(out.content).toContain('iMessage bridge is currently disabled, so this message was NOT sent.');
    expect(out.content).toContain(`SMS IS live on this server (approved: Householder <+17075550100>)`);
    expect(out.content).toContain('send it with sms_send instead');
    // the dashboard is still offered — but after, and only as the fallback
    expect(out.content.indexOf('sms_send')).toBeLessThan(out.content.indexOf('dashboard chat'));
  });

  it('CONTROL — nothing else live: the sentence is byte-identical to the one at HEAD', async () => {
    const out = await send();
    expect(out.content).toBe(
      'iMessage bridge is currently disabled, so this message was NOT sent. '
      + 'Tell the user that iMessage is turned off on this server and respond to them in the dashboard chat instead. '
      + 'To re-enable iMessage delivery, the user can start it from Settings → Channels → iMessage Bridge.');
  });

  it('CONTROL — the door still REFUSES; naming an alternative is not sending one', async () => {
    enableTwilioSms([{ name: 'Householder', address: '+17075550100' }]);
    const out = await send();
    expect(out.isError).toBe(true);
    expect(out.content).toContain('NOT sent');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// §3 — DOOR 2. Ladder row 7. The wall is unchanged; the escalation gains an aim.
// ══════════════════════════════════════════════════════════════════════════════
describe('the sub-agent permission wall', () => {
  const row7 = () => gatesForCall('imessage_send', {}).find((g) => g.row === '7');

  // UX-ACCESS A1 re-keyed row 7 from `primary_only` to `channel` — the same
  // refusal, asked of the agent's own iMessage grant rather than of the role
  // singleton. The message below is still asserted byte-for-byte, which is the
  // half this file exists for.
  it('still fires, for both walled tools, now keyed on the channel', () => {
    for (const tool of ['imessage_send', 'imessage_list_contacts']) {
      const g = gatesForCall(tool, {}).find((x) => x.row === '7');
      expect(g, tool).toBeDefined();
      expect(g!.kind).toBe('channel');
      expect(g!.kind === 'channel' && g!.channel).toBe('imessage');
    }
  });

  it('names the channel that IS live, so the escalation is about the right door', () => {
    enableTwilioSms([{ name: 'Householder', address: '+17075550100' }]);
    const g = row7()!;
    expect(g.message).toContain('this agent has no grant for this channel, so imessage_send sent nothing.');
    expect(g.message).toContain(`SMS is enabled on this server (approved: Householder (+17075550100))`);
    // and it does NOT offer the sub-agent a tool it also may not call
    expect(g.message).toContain('under its own grant, so name SMS when you ask');
  });

  it('CONTROL — nothing live: the message is byte-identical to the one at HEAD', () => {
    expect(row7()!.message).toBe(
      'Permission denied: this agent has no grant for this channel, so imessage_send sent nothing. The owner or the main agent can give it.');
  });

  it('CONTROL — no OTHER row gained a channel clause', () => {
    enableTwilioSms([{ name: 'Householder', address: '+17075550100' }]);
    const g13 = gatesForCall('cost_summary', {}).find((x) => x.row === '13');
    expect(g13!.message).toBe('Permission denied: only the primary agent can call cost_summary.');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// §4: a relay to a request with no channel to answer on is the dashboard copy, never a refusal.
// ══════════════════════════════════════════════════════════════════════════════
describe('a request with no channel door is answered on the dashboard, with nothing to refuse', () => {
  it('a DASHBOARD-origin request has no channel address (the incident)', () => {
    expect(replyAddressFor({ channel: 'dashboard' })).toBeNull();
  });

  it('a voice-origin request likewise: the call is over, the dashboard IS the delivery', () => {
    expect(replyAddressFor({ channel: 'voice' })).toBeNull();
  });

  it('CONTROL: every REAL channel still has an address, so its reply goes through the sender and its check', () => {
    expect(replyAddressFor({ channel: 'imessage', sender: '+17075550100' })).not.toBeNull();
    expect(replyAddressFor({ channel: 'sms', sender: '+17075550100' })).not.toBeNull();
    expect(replyAddressFor({ channel: 'email', sender: 'a@example.com', emailMessageId: '<m@x>' })).not.toBeNull();
    expect(replyAddressFor({ channel: 'teams', sender: 'a@example.com', chatId: 'chat-1', chatType: 'dm' })).not.toBeNull();
  });
});

describe('a send verb without the grant', () => {
  it('says the grant is missing and who can give it, not that only the primary agent may', async () => {
    const out = await commsHandlers['sms_send']!({ agentId: 'no-grant-helper', args: { to: '+17075550100', body: 'hi' } } as never);
    expect(out.content).toContain('this agent has no grant for this channel');
    expect(out.content).not.toContain('only the primary agent');
  });
});
