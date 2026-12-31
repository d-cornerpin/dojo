// A send's receipt holds the start of the words its delivery row keeps, credentials blanked, and a repeat of the same
// send is still recognised by it. Real send tools, a stand-in `imsg` and a stand-in Gmail; every value is made up.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});
vi.mock('../../google/client.js', () => ({ googleRead: vi.fn(), googleWrite: vi.fn(async () => ({ ok: true, data: { id: 'sent-1', threadId: 't-1' } })) }));

import '../../agent/tools/cat/comms.js';
import { forgetHandedCredentialValues, noteHandedCredentialValues } from '../../credentials/secret-values.js';
import { executeGoogleWriteTool } from '../../google/tools-write.js';
import { receiptOfSend } from '../store.js';
import { toolResultOf } from '../../agent/tool-outcome.js';
import { turnContext } from '../../agent/turn-context.js';
import { initState } from '../../agent/v2/state.js';
import { runRefusalGates } from '../../agent/v2/steps/execute/refusal-gates.js';
import { turnRow } from '../../agent/v2/__tests__/helpers/live-turn.js';
import { AGENT, PERSON, testDb } from '../../agent/v2/__tests__/helpers/reply-sender.js';
import { imsgCalls, imsgToolWorld, imessageSend, requestByIMessage } from '../../agent/v2/__tests__/helpers/imsg-tool-send.js';

const SECRET = 'made-up-pass-1';
const OTHER_SECRET = 'made-up-pass-2';
const WITH = `The gate opens with ${SECRET} until noon.`;
const BLANKED = 'The gate opens with <redacted-credential> until noon.';
const PLAIN = 'The gate opens at noon.';
const MAIL = { to: 'person@example.com', subject: 'The gate', body: `${'x'.repeat(290)} ${SECRET} until noon.` };

imsgToolWorld();
beforeEach(() => {
  forgetHandedCredentialValues();
  noteHandedCredentialValues(AGENT, [SECRET, OTHER_SECRET]);
  requestByIMessage();
  testDb().prepare('DELETE FROM turns').run();
  testDb().prepare("INSERT INTO google_accounts (id, kind, position, email, enabled, connected, send_email) VALUES ('user', 'user', 1, 'owner@example.com', 1, 1, 1)").run();
  turnRow(AGENT, 7, { kind: 'ask', id: 'm-im' });
});

const receipts = (): string[] => testDb().prepare('SELECT sent_text FROM tool_receipts ORDER BY rowid').pluck().all() as string[];

/** Turn 7, serving the request, texts this. */
async function texted(message: string): Promise<void> {
  expect(toolResultOf(await imessageSend({ message })).isError).toBeFalsy();
}

/** What a send on turn 8, serving the same request, is told: null when it goes. */
function sentAgain(args: Record<string, unknown>, name = 'imessage_send', seen = new Set<string>()): string | null {
  turnRow(AGENT, 8, { kind: 'ask', id: 'm-im' }, true);
  const state = initState({ agentId: AGENT, turnNumber: 8, lastUserMessageContent: null } as never);
  return runRefusalGates(state as never, { id: 'call-8', name, arguments: args } as never, { agentId: AGENT, turnNumber: 8,
    turnCtx: { root: turnContext(AGENT)!.root, turnNumber: 8, refusedOnceSigs: seen }, result: { toolCalls: [] } } as never).refusal?.content ?? null;
}
/** Turn 7 mails MAIL. */
const mailed = async (): Promise<void> => expect(await executeGoogleWriteTool('user_gmail_send', MAIL, AGENT, 'A Worker')).toContain('Email sent');
const textAgain = (message: string): string | null => sentAgain({ recipient: PERSON, message });

describe('a receipt blanks credentials and still knows a repeat', () => {
  it('the person gets the credential; the receipt and the delivery row hold it blanked', async () => {
    await texted(WITH);
    expect(imsgCalls().join()).toContain(SECRET);
    expect(receipts()).toEqual([BLANKED]);
    expect(testDb().prepare("SELECT json_extract(payload_json, '$.text') FROM deliveries WHERE tool = 'imessage_send'").pluck().get()).toBe(BLANKED);
  });

  it('a credential that crosses the 300th or the 500th character leaves no part of itself', async () => {
    await mailed();
    await texted(`${'x'.repeat(490)} ${SECRET}`);
    expect(receipts()).toHaveLength(2);
    expect(receipts().join()).not.toContain('made');
  });

  it('a repeat is recognised without a credential, with one, and in a mail', async () => {
    await texted(PLAIN);
    expect(textAgain(PLAIN)).toContain('Turn 7 already sent this same message');
    expect(textAgain(PLAIN)).not.toContain('credentials');
    await texted(WITH);
    expect(textAgain(WITH)).toContain('Turn 7 already sent this same message');
    await mailed();
    expect(sentAgain(MAIL, 'user_gmail_send')).toContain('Turn 7 already sent this same message');
  });

  it('a repeat of a long message is recognised when the cut falls on a space', async () => {
    const long = `${'x'.repeat(499)} and more.`;
    await texted(long);
    expect(textAgain(long)).toContain('Turn 7 already sent this same message');
  });

  it('a repeat is recognised when its credential became known only after the first send', async () => {
    forgetHandedCredentialValues();
    await texted(WITH);
    noteHandedCredentialValues(AGENT, [SECRET]);
    expect(textAgain(WITH)).toContain('Turn 7 already sent this same message');
  });

  it('other words go at once, with a credential or without', async () => {
    await texted(PLAIN);
    await texted(WITH);
    expect(textAgain('The gate opens at one.')).toBeNull();
    expect(textAgain(`The door opens with ${SECRET} until noon.`)).toBeNull();
  });

  it('the same words with another credential go at once', async () => {
    await texted(WITH);
    expect(textAgain(`The gate opens with ${OTHER_SECRET} until noon.`)).toBeNull();
    expect(textAgain(WITH)).toContain('Turn 7 already sent this same message');
  });

  it('after a restart, when only the record is left, they are held once with the reason, and the identical call goes', async () => {
    await texted(WITH);
    forgetHandedCredentialValues();
    noteHandedCredentialValues(AGENT, [SECRET, OTHER_SECRET]);
    const call = { recipient: PERSON, message: `The gate opens with ${OTHER_SECRET} until noon.` };
    const seen = new Set<string>();
    expect(sentAgain(call, 'imessage_send', seen)).toContain('its record leaves credentials out, so it may have held another one');
    expect(sentAgain(call, 'imessage_send', seen)).toBeNull();
  });

  it('the look for a send on record after a crash finds the same words and no others', async () => {
    await texted(WITH);
    testDb().prepare('UPDATE deliveries SET receipt_id = NULL').run();   // the crash came before the send's own row was written
    const look = (sentText: string) => receiptOfSend(AGENT, { tool: 'imessage_send', recipient: PERSON, sentText, rootKind: 'ask', rootId: 'm-im', since: '2000-01-01 00:00:00' });
    expect(look(WITH)).not.toBeNull();
    expect(look(BLANKED)).not.toBeNull();
    expect(look(PLAIN)).toBeNull();
  });
});
