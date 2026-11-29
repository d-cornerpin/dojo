// The agent's own iMessage to the person who asked goes out with its words but not its file; the agent's short
// closing line then passes the reply checks and goes to that person, once, and the request stays closed on the first
// send. A send with every file holds the short line as a repeat. Real imessage_send (stand-in `imsg`), result step,
// reply checks, router and sender.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});

import '../../tools/cat/comms.js';
import { homeDir } from '../../../home.js';
import { toolResultOf } from '../../tool-outcome.js';
import { turnContext } from '../../turn-context.js';
import { initState, advance } from '../state.js';
import { recordToolResultEffects } from '../steps/execute/post-result.js';
import { routeTerminalReply } from '../steps/finalize/route-reply.js';
import { deliverDueReplies } from '../channel-sender.js';
import { endTurn, steered } from '../steps/post-call-classify/__tests__/post-call-kit.js';
import { testDb, AGENT, PERSON } from './helpers/reply-sender.js';
import { imsgToolWorld, imsgCalls, requestByIMessage, imessageSend, askState } from './helpers/imsg-tool-send.js';

const files = { went: '', missed: '' };
imsgToolWorld('case "$*" in *missed.png*) exit 1;; esac\nexit 0');
beforeAll(() => {
  const dir = path.join(homeDir(), '.dojo', 'uploads', AGENT);
  fs.mkdirSync(dir, { recursive: true });
  for (const k of ['went', 'missed'] as const) { files[k] = path.join(dir, `${k}.png`); fs.writeFileSync(files[k], 'PNG'); }
});

const CLOSING = 'Sorry, the photo did not send.';
const counterparty = { kind: 'user', name: 'a person', relation: 'known_contact', channel: 'imessage', senderId: PERSON, threadId: null, senderIsAgent: false };
const address = { kind: 'person', isOwner: false, boundChannel: 'imessage', autoRoutes: true, deliveryChannel: 'imessage', routed: true, inboundChannel: 'imessage', senderId: PERSON };

/** The turn sends the hello with `file`, then ends with the closing words; returns the request id. */
async function helloThenClose(file: string): Promise<string> {
  const id = requestByIMessage();
  const tc = { id: 'call-im', name: 'imessage_send', arguments: { recipient: PERSON, message: 'Hello! Here is the picture.', attachments: [file] } };
  const result = toolResultOf(await imessageSend(tc.arguments));
  let state = advance(initState({ agentId: AGENT, turnNumber: 7 } as never), { inboundChannel: 'imessage', inboundContext: { chatType: 'dm', recipientAddress: PERSON } } as never);
  const ctx = { agentId: AGENT, turnNumber: 7, db: testDb(), counterparty, persistRoutingMarker: () => {} };
  state = (await recordToolResultEffects(state, tc, result, ctx as never)).state;
  const turnCtx = { address, root: turnContext(AGENT)!.root, replyFiles: [] };
  const checked = await endTurn(CLOSING, [{ ...result }], undefined, turnCtx, { agentId: AGENT, turnNumber: 7, db: testDb(), counterparty });
  if (steered(checked).includes('redundant-closeout')) return id;
  state = advance(state, { lastAssistantTextForIM: CLOSING });
  await routeTerminalReply(state, { ...ctx, turnCtx, chosenConvKey: 'c', settledContextWakeTurn: false, isEngineTurn: false } as never);
  await deliverDueReplies(Date.now() + 60_000);
  return id;
}

const sentTexts = (): string[] => imsgCalls().filter((c) => c.includes('--text'));
const askRow = (id: string) => testDb().prepare('SELECT state, result_delivery_id FROM work WHERE id = ?').get(id) as { state: string; result_delivery_id: string };
const toolSendRow = (): string => (testDb().prepare("SELECT id FROM deliveries WHERE tool = 'imessage_send' ORDER BY rowid LIMIT 1").get() as { id: string }).id;

describe('after a missed file the closing reply reaches the person', () => {
  it('words go, the file misses: the closing words reach them once, the request closed once on the first send', async () => {
    const id = await helloThenClose(files.missed);
    expect(sentTexts()).toHaveLength(2);
    expect(sentTexts().filter((c) => c.includes('photo did not send'))).toHaveLength(1);
    expect(imsgCalls().filter((c) => c.includes('--file'))).toHaveLength(1);
    expect(askRow(id)).toEqual({ state: 'done', result_delivery_id: toolSendRow() });
    expect(askState(id).state).toBe('done');
  });

  it('control: every file goes, the short line is held as a repeat and not texted', async () => {
    await helloThenClose(files.went);
    expect(sentTexts()).toHaveLength(1);
  });
});
