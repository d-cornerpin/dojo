// Whole turns of the owner, by dashboard and by text, through the real send tool: a reply that claims a send goes out as
// written, unless a send of that turn did not land. The decision model's verdicts and the agent are scripted.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => './helpers/scripted-turn.js');
vi.mock('../../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../services/safe-senders.js', async (orig) => ({ ...(await orig<object>()), isOwnerIMessageRecipient: (r: string) => r === '+15550100001' }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});
vi.mock('../../../logger.js', async () => (await import(H)).loggerMock());

import '../../tools/cat/comms.js';   // first, so that the send tool reads the bridge's status above
import path from 'node:path';
import { installJudgment } from '../../decision-hooks.js';
import { homeDir } from '../../../home.js';
import { plantImsg } from '../../../services/__tests__/imsg-stand-in.js';
import { call, count, deliverAll, FIRST, openDesk, OWNER_PHONE, ownerSays, SECOND, turn, writes } from '../../../work/__tests__/helpers/contact-desk.js';
import { db, model } from './helpers/scripted-turn.js';

const said = () => db().prepare("SELECT content FROM messages WHERE role = 'assistant' AND content NOT LIKE '[{%' ORDER BY seq").pluck().all();
const notes = () => db().prepare("SELECT content FROM messages WHERE role = 'system' AND (content LIKE '[System: your reply%' OR content LIKE '[Engine: your reply%') ORDER BY seq").pluck().all() as string[];
const sends = () => count("deliveries WHERE tool = 'imessage_send' AND outcome = 'delivered'");
const judge = (verdicts: Record<string, boolean>) => installJudgment(async (purpose, a) => (purpose !== 'reply_claims' ? null
  : Object.fromEntries(Object.keys(a.questions).map((k) => [k, k in verdicts ? verdicts[k] : false]))));
const TO_OTHERS = { claims_sent_to_third_party: true }, TO_THEM = { claims_sent_to_counterparty: true };

beforeEach(() => {
  openDesk();
  const imsg = path.join(homeDir(), '.dojo', 'bin', 'imsg');
  plantImsg('exit 0', imsg);
  vi.stubEnv('PATH', `${path.dirname(imsg)}:${process.env.PATH}`);
});
afterEach(() => { vi.unstubAllEnvs(); });

describe.each(['dashboard', 'text'])('the owner by %s', (by) => {
  let n = 0;
  const asks = async (words: string) => { if (by === 'text') writes(`text-${++n}`, words, OWNER_PHONE); else await ownerSays(words); };
  /** A turn that texts Second, ten minutes ago. */
  const secondWasTexted = async () => {
    judge({});
    await asks('Please text Second that dinner is at 7.');
    await turn(call('imessage_send', { recipient: SECOND, message: 'Dinner is at 7.' }), { content: 'Done.' });
    deliverAll();
    db().prepare("UPDATE deliveries SET created_at = datetime('now', '-10 minutes')").run();
    model.calls.length = 0;
  };
  /** The next turn, whose first reply the model reads by `verdicts`; the agent repeats it when it is held. */
  const thenReplies = async (words: string, reply: string, verdicts: Record<string, boolean>) => {
    judge(verdicts);
    await asks(words);
    await turn({ content: reply }, { content: reply });
    model.script.length = 0;
  };

  /** The bridge refuses, and the next turn starts with a send. */
  const failsToText = (recipient: string) => {
    plantImsg('exit 1', path.join(homeDir(), '.dojo', 'bin', 'imsg'));
    model.script.push(call('imessage_send', { recipient, message: 'Dinner is at 7.' }));
  };

  // By dashboard the person replied to has no address, so a claimed send to them is never examined.
  const READ_AS = [['to somebody else', TO_OTHERS], ...(by === 'text' ? [['to the person asking', TO_THEM] as const] : [])] as const;

  it.each(READ_AS)('a claim read as a send %s goes out unheld when no send ran', async (_what, verdict) => {
    await thenReplies('Does Second know about dinner?', 'Yes, I texted her.', verdict);
    expect([notes(), model.calls.length, said().at(-1), sends()]).toEqual([[], 1, 'Yes, I texted her.', 0]);
  });

  it.each(READ_AS)('a true yes about an earlier send, read as a send %s, goes out unheld', async (_what, verdict) => {
    await secondWasTexted();
    await thenReplies('Does Second know about dinner?', 'Yes, I texted her.', verdict);
    expect([notes(), model.calls.length, said().at(-1), sends()]).toEqual([[], 1, 'Yes, I texted her.', 1]);
  });

  it.each(READ_AS)('a claim read as a send %s is held once when the send of this turn failed', async (_what, verdict) => {
    failsToText(SECOND);
    await thenReplies('Tell Second that dinner is at 7.', 'I texted Second.', verdict);
    expect(notes()).toEqual([expect.stringContaining('record for iMessage to Second is "failed": that send did NOT land. Either retry the send')]);
    expect([model.calls.length, said().at(-1)]).toEqual([3, 'I texted Second.']);
  });

  it('the note names an earlier send, which the reply may be about', async () => {
    await secondWasTexted();
    failsToText(FIRST);
    await thenReplies('Does everybody know about dinner?', 'Yes, I texted Second and the rest.', TO_OTHERS);
    expect(notes()).toEqual([expect.stringMatching(/record for iMessage to First is "failed": that send did NOT land\. The record shows an earlier send: iMessage to Second/)]);
  });

  it('a send that failed in an earlier turn holds nothing', async () => {
    failsToText(SECOND);
    await thenReplies('Tell Second that dinner is at 7.', 'It did not go through.', {});
    model.calls.length = 0;
    await thenReplies('Does Second know?', 'Yes, I texted Second.', TO_OTHERS);
    expect([notes(), model.calls.length]).toEqual([[], 1]);
  });
});
