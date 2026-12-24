// On a look, a turn nobody started, a call that can reach anyone but the owner is not made, and its result names the
// owner as the way. A send to the owner goes, and an ordinary turn sends to anyone as before.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const sent = vi.hoisted(() => vi.fn(async (..._: unknown[]) => ({ ok: true, data: { id: 'x1' }, error: null })));
vi.mock('../../../google/client.js', async (orig) => ({ ...(await orig<object>()), googleWrite: sent }));
vi.mock('../../../microsoft/client.js', async (orig) => ({ ...(await orig<object>()), msGraphWrite: sent }));
vi.mock('../../../services/imessage-run.js', async (orig) => ({
  ...(await orig<object>()), getImsgPath: () => '/stand-in/imsg', runMessagesProgram: async (...a: unknown[]) => { await sent(...a); return ''; },
}));
vi.mock('../../../services/imessage-health.js', async (orig) => ({ ...(await orig<object>()), messagesReadNow: () => true }));
await import('../../../services/capability-registry.js');
const bridge = await vi.importActual<typeof import('../../../services/imessage-bridge.js')>('../../../services/imessage-bridge.js');
const status = bridge.getIMBridgeStatus;
vi.spyOn(bridge, 'getIMBridgeStatus').mockImplementation(() => ({ ...status(), running: true, enabled: true, connected: true }));
const { scratchDojo, MAIN } = await import('./scratch-dojo.js');
const { text } = await scratchDojo('look-sends');
const { getDb } = await import('../../../db/connection.js');
const { asTurn, openTurnContext } = await import('../../turn-context.js');
const { insertEngineEventIfAbsent } = await import('../../../memory/message-store.js');

const OWNER = 'owner@example.com', OWNER_PHONE = '+15550009999', CONTACT = 'friend@example.com', CONTACT_PHONE = '+15550001111';
const event = { title: 'Lunch', start: '2030-01-02T12:00:00Z', end: '2030-01-02T13:00:00Z' };
const mail = { subject: 'Hello', body: 'Hi.' };

/** Open a turn started by an engine event of this intent; `look` makes it a look. */
const turnOf = (intent: string): void => {
  const page = insertEngineEventIfAbsent({ agentId: MAIN, content: 'page', originIntent: intent as never, work: null });
  Object.assign(openTurnContext(MAIN), { turnNumber: 1, triggerMessageId: page!.id });
};

beforeEach(() => {
  const db = getDb();
  db.prepare('DELETE FROM messages').run();
  for (const t of ['google_accounts', 'microsoft_accounts']) for (const [kind, email] of [['agent', 'agent@example.com'], ['user', OWNER]]) {
    db.prepare(`INSERT OR REPLACE INTO ${t} (id, kind, position, email, enabled, connected, send_email) VALUES (?, ?, 1, ?, 1, 1, 1)`).run(`${t}-${kind}`, kind, email);
  }
  const set = db.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)');
  set.run('owner_name', 'Owner');
  set.run('imessage_approved_senders', JSON.stringify([
    { address: OWNER_PHONE, name: 'Owner', is_primary: true }, { address: CONTACT_PHONE, name: 'Friend', is_primary: false },
  ]));
  sent.mockClear();
});

describe('a look', () => {
  it.each<[string, Record<string, unknown>]>([
    ['imessage_send', { recipient: CONTACT_PHONE, message: 'hi' }],
    ['imessage_send', { to: CONTACT_PHONE, message: 'hi' }],
    ['sms_send', { to: CONTACT_PHONE, body: 'hi' }],
    ['voice_call', { to: CONTACT_PHONE }],
    ['gmail_send', { to: CONTACT, ...mail }],
    ['user_gmail_send', { to: `Owner <${OWNER}>, Friend <${CONTACT}>`, ...mail }],
    ['gmail_send', { to: OWNER, cc: CONTACT, ...mail }],
    ['gmail_reply', { message_id: 'm1', body: 'hi' }],
    ['gmail_forward', { message_id: 'm1', to: CONTACT }],
    ['outlook_send', { to: CONTACT, ...mail }],
    ['outlook_reply', { message_id: 'm1', body: 'hi' }],
    ['outlook_forward', { message_id: 'm1', to: CONTACT }],
    ['teams_create_chat', { members: [CONTACT] }],
    ['teams_send_message', { chat_id: 'c1', message: 'hi' }],
    ['teams_send_channel_message', { team_id: 't1', channel_id: 'ch1', message: 'hi' }],
    ['calendar_create', { ...event, attendees: [CONTACT] }],
    ['calendar_create_ms', { ...event, attendees: [CONTACT] }],
    ['calendar_respond_invite', { event_id: 'e1', response: 'accepted', attendee_email: OWNER }],
    ['calendar_respond_invite_ms', { event_id: 'e1', response: 'accept' }],
    ['calendar_update', { event_id: 'e1', title: 'Later' }],
    ['user_calendar_delete', { event_id: 'e1' }],
    ['calendar_update_ms', { event_id: 'e1', title: 'Later' }],
    ['user_calendar_delete_ms', { event_id: 'e1' }],
    ['drive_share', { file_id: 'f1', email: CONTACT }],
    ['onedrive_share', { file_id: 'f1', type: 'invite', email: CONTACT }],
  ])('%s to someone else is not made and names the owner as the way (%o)', async (tool, args) => {
    turnOf('look');
    const said = await text(MAIN, tool, args);
    expect(said).toContain('This turn is a look, on which you write only to Owner');
    expect(said).toContain('Tell Owner what you would send, to whom and why, and send it when Owner says so.');
    expect(sent).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, unknown>]>([
    ['imessage_send', { recipient: OWNER_PHONE, message: 'a look turned this up' }],
    ['gmail_send', { to: `Owner <${OWNER}>`, ...mail }],
    ['calendar_create', { ...event, attendees: [OWNER] }],
    ['calendar_create', event],
    ['drive_share', { file_id: 'f1', email: OWNER }],
  ])('%s that reaches nobody but the owner is made (%o)', async (tool, args) => {
    turnOf('look');
    expect(await text(MAIN, tool, args)).not.toContain('This turn is a look');
    expect(sent).toHaveBeenCalled();
  });

  it("does not hold an earlier turn's reply that is tried again while the look is live", async () => {
    turnOf('look');
    const retry = await asTurn(MAIN, { turnNumber: 0, root: null, convKey: null }, () => text(MAIN, 'teams_send_message', { chat_id: 'c1', message: 'hi' }));
    expect(retry).not.toContain('This turn is a look');
    expect(sent).toHaveBeenCalled();
  });
});

describe('an ordinary turn', () => {
  it.each<[string, Record<string, unknown>]>([
    ['imessage_send', { recipient: CONTACT_PHONE, message: 'hi' }],
    ['gmail_send', { to: CONTACT, ...mail }],
    ['calendar_update_ms', { event_id: 'e1', title: 'Later' }],
  ])('%s to someone else is made', async (tool, args) => {
    turnOf('promise_due');
    expect(await text(MAIN, tool, args)).not.toContain('This turn is a look');
    expect(sent).toHaveBeenCalled();
  });
});
