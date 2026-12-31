// The record of a send (its delivery row and its receipt) hides every saved login's secrets, whoever saved them and
// also short ones, and text shaped like a password; the person always receives the words themselves.
// The owner's own dashboard route, the real send tool and reply router, a stand-in `imsg`; every value is made up.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../agent/access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../services/presence.js', () => ({ getPresence: () => 'in_dojo', isImessageConfigured: () => true }));
vi.mock('../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../services/imessage-bridge.js')>();
  return { ...real, isIMessageSwitchedOn: () => true, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});

import '../../agent/tools/cat/comms.js';
import { forgetHandedCredentialValues } from '../../credentials/secret-values.js';
import { credentialsRouter } from '../../gateway/routes/credentials.js';
import { toolResultOf } from '../../agent/tool-outcome.js';
import { turnContext } from '../../agent/turn-context.js';
import { initState } from '../../agent/v2/state.js';
import { deliverDueReplies } from '../../agent/v2/channel-sender.js';
import { routeTerminalReply } from '../../agent/v2/steps/finalize/route-reply.js';
import { AGENT, personTurn, testDb } from '../../agent/v2/__tests__/helpers/reply-sender.js';
import { imsgCalls, imsgToolWorld, imessageSend, requestByIMessage } from '../../agent/v2/__tests__/helpers/imsg-tool-send.js';

const HIDDEN = '<redacted-credential>';
let logins = 0;

imsgToolWorld();
beforeEach(() => {
  forgetHandedCredentialValues();
  requestByIMessage();
});

/** The owner saves (or, with an id, edits) a login on the dashboard; returns its id. */
async function ownerSaves(credentials: Record<string, unknown>, id?: string): Promise<string> {
  const res = await credentialsRouter.request(id ? `/${id}` : '/', { method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ service_name: `alarm-${logins += 1}`, credentials }) });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: { id: string } }).data.id;
}
const texted = async (message: string): Promise<void> => expect(toolResultOf(await imessageSend({ message })).isError).toBeFalsy();
/** Whether the person's phone got exactly these words, and no placeholder in any message. */
const personGot = (words: string): boolean => imsgCalls().some((call) => call.includes(words)) && !imsgCalls().join().includes(HIDDEN);
/** Whether the newest delivery row and receipt both hold exactly these words. */
const recorded = (words: string): boolean =>
  testDb().prepare("SELECT json_extract(payload_json, '$.text') FROM deliveries WHERE tool = 'imessage_send' ORDER BY rowid DESC LIMIT 1").pluck().get() === words
  && testDb().prepare('SELECT sent_text FROM tool_receipts ORDER BY rowid DESC LIMIT 1').pluck().get() === words;

/** The turn ends with this reply, routed and sent; returns the words of its row, null when none was queued. */
async function replies(text: string): Promise<string | null> {
  const [fake, bare] = personTurn(text, { channel: 'imessage' }, 7) as unknown as [object, { turnCtx: object }];
  const ctx = { ...bare, broadcast: () => {}, turnCtx: { ...bare.turnCtx, root: turnContext(AGENT)!.root } };
  await routeTerminalReply({ ...initState({ agentId: AGENT, turnNumber: 7 } as never), ...fake } as never, ctx as never);
  await deliverDueReplies(Date.now());
  return (testDb().prepare("SELECT json_extract(payload_json, '$.text') FROM deliveries WHERE tool = 'auto-route'").pluck().get() as string | undefined) ?? null;
}

describe('the record of a send hides every saved secret', () => {
  it('a short code the owner saved, which this agent never used', async () => {
    await ownerSaves({ user: 'household', pin: '4821', backup_code: 59307, site: 'alarm.example.com' });
    const words = 'The code is 4821, or 59307; the household number 14821 stays, at alarm.example.com.';
    await texted(words);
    expect(personGot(words)).toBe(true);
    expect(recorded(`The code is ${HIDDEN}, or ${HIDDEN}; the household number 14821 stays, at alarm.example.com.`)).toBe(true);
  });

  it('a value the owner put in later', async () => {
    const id = await ownerSaves({ password: 'made-up-one' });
    await ownerSaves({ password: 'made-up-two' }, id);
    await texted('It opens with made-up-two.');
    expect(personGot('It opens with made-up-two.')).toBe(true);
    expect(recorded(`It opens with ${HIDDEN}.`)).toBe(true);
  });

  it('a password that is saved nowhere, by its shape', async () => {
    await texted('Password: x9f2kk11');
    expect(personGot('Password: x9f2kk11')).toBe(true);
    expect(recorded(`Password: ${HIDDEN}`)).toBe(true);
  });

  it('a short value that is an ordinary word only where it stands alone, and one of three characters never', async () => {
    await ownerSaves({ password: 'home', pin: '123' });
    const words = 'We are home; the homework took 123 minutes. Home by six.';
    await texted(words);
    expect(personGot(words)).toBe(true);
    expect(recorded(`We are ${HIDDEN}; the homework took 123 minutes. Home by six.`)).toBe(true);
  });

  it('an ordinary long number, a web address, a boarding pass and a postal code stay as they are', async () => {
    await ownerSaves({ user: 'household', zip_code: '20500', pass: 'made-up-one' });
    const words = 'Order 114-3941689-8772232, parcel 1Z999AA10123456784, call +12025550147 or see https://shop.example.com/track/9400111899223100001234?ref=mail&id=88172635. '
      + 'Your boarding pass: seat 14C, pass: gold; token: 5; send it to 20500 Washington.';
    await texted(words);
    expect(personGot(words)).toBe(true);
    expect(recorded(words)).toBe(true);
  });
});

describe('the reply after such a send', () => {
  beforeEach(async () => { await ownerSaves({ pin: '4821' }); });

  it('that says the same again is not sent a second time', async () => {
    await texted('The code is 4821.');
    expect(await replies('The code is 4821.')).toBeNull();
    expect(imsgCalls().filter((call) => call.includes('4821'))).toHaveLength(1);
  });

  it('that goes on after the same words sends only the rest', async () => {
    await texted('The code is 4821.');
    expect(await replies('The code is\n4821. Press 4821 twice.')).toBe('Press 4821 twice.');
    expect(personGot('Press 4821 twice.')).toBe(true);
  });

  it('that says the same with another saved code goes whole', async () => {
    await ownerSaves({ pin: '7365' });
    await texted('The code is 4821.');
    expect(await replies('The code is 7365.')).toBe('The code is 7365.');
    expect(personGot('The code is 7365.')).toBe(true);
  });

  it('that says something else goes whole, with the code', async () => {
    await texted('The code is 4821.');
    expect(await replies('The door code is 4821.')).toBe('The door code is 4821.');
    expect(personGot('The door code is 4821.')).toBe(true);
  });
});
