// A tell records on a door the box has and on no other: an unlisted channel answers with the doors that do
// exist, and a recorded tell says plainly that nothing has been sent yet and names the way to send it.
// `raisedLines` renders the record of what the agent brought the owner and what he wrote since.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fenceExternal } from '@dojo/shared';

const frames = vi.hoisted(() => ({ list: [] as Array<{ type?: string }>, onFrame: null as null | ((f: { type?: string }) => void) }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: (f: { type?: string }) => { frames.list.push(f); frames.onFrame?.(f); }, stampPersistedRow: (e: unknown) => e }));
const live = vi.hoisted(() => ({ bridge: false }));
vi.mock('../imessage-bridge.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isIMBridgeRunning: () => live.bridge }));
// The Messages program is a recording stand-in: no test here reaches the real one.
const runMock = vi.hoisted(() => vi.fn(async (_program: string, _argv: readonly string[]) => ''));
vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => '/stand-in/imsg',
  runMessagesProgram: runMock,
}));
vi.mock('../imessage-health.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), messagesReadNow: () => true }));
// The capability registry is loaded here, before the tool graph: inside that graph the bridge's own imports pull the
// registry in, and there a mock of the bridge does not reach it, so its imessage door would stay shut for good.
await import('../capability-registry.js');
// The send tool binds to the bridge module the registry's own imports loaded: its status is faked there.
const realBridge = await vi.importActual<typeof import('../imessage-bridge.js')>('../imessage-bridge.js');
const bridgeStatus = realBridge.getIMBridgeStatus;
vi.spyOn(realBridge, 'getIMBridgeStatus').mockImplementation(() => ({ ...bridgeStatus(), running: live.bridge, enabled: live.bridge, connected: live.bridge }));
const { scratchDojo, MAIN, HELPER } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { text, run, blocked } = await scratchDojo('raise');
const { toolResultOf } = await import('../../agent/tool-outcome.js');
const { getDb } = await import('../../db/connection.js');
const { checkRaise, raised, raisedLines } = await import('../raise/raises.js');
const { openTurnContext, endTurnContext, turnContext } = await import('../../agent/turn-context.js');
const { createEntry } = await import('../../vault/store.js');
const { getOwnerName } = await import('../../config/platform.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { resolveOrCreateConversation } = await import('../../memory/conversations.js');
const { conversationFor } = await import('../../agent/v2/deliveries.js');
const { recordDashboardDelivery } = await import('../../agent/v2/outbound.js');
const { substantiveReplySince } = await import('../../agent/v2/answered-edge.js');
const { reclassifyTurnDrafts } = await import('../../agent/v2/steps/teardown/draft-reclassify.js');

/** The word stub: one number per word, 1 when the embedded text holds the word, else 0. */
const WORDS = ['shoot', 'moved', 'march', 'dentist', 'cleaning'];

const setConfig = (key: string, value: string): void => {
  getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
};
/** The owner's switch for the agent acting on its own. */
const switchOn = (): void => setConfig('initiative', 'on');
/** The box: the owner saved on iMessage and the bridge running. */
const iMessageBox = (): void => {
  setConfig('imessage_approved_senders', JSON.stringify([
    { address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' },
    { address: '+15550001111', name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: 'project_only' },
  ]));
  live.bridge = true;
};
/** A turn the agent is answering: its number in the bag, and the row that matches it. */
const openTurn = (turnNumber: number): void => {
  openTurnContext(MAIN).turnNumber = turnNumber;
  getDb().prepare(
    `INSERT INTO turns (agent_id, turn_number, kind, subject_kind, source_message_id, answered, effectful_calls, started_at)
     VALUES (?, ?, NULL, 'none', NULL, 0, 0, datetime('now'))`,
  ).run(MAIN, turnNumber);
};
const raiseRows = (): Array<Record<string, unknown>> => getDb().prepare('SELECT * FROM raises').all() as Array<Record<string, unknown>>;
const looks = (id: string): number => (getDb().prepare('SELECT retrieval_count FROM vault_entries WHERE id = ?').get(id) as { retrieval_count: number }).retrieval_count;

/** The owner is Out: not looking at the dashboard. */
const out = (): void => setConfig('user_presence', 'away');
/** Whose turn this is: the bag carries the address the reply of this turn goes back to. */
const addressTurn = (address: NonNullable<NonNullable<ReturnType<typeof turnContext>>['address']>): void => {
  const bag = turnContext(MAIN);
  if (bag) bag.address = address;
};
const OWNER_ADDRESS = { kind: 'person', isOwner: true, senderId: '+15550009999', inboundChannel: 'imessage', name: 'Owner' };
const CONTACT = '+15550001111';
const CONTACT_ADDRESS = { kind: 'person', isOwner: false, senderId: CONTACT, inboundChannel: 'imessage', name: 'Coordinator' };
/** The contact's turn: her message opens her request, and this turn answers it, so the reply goes back to her. */
const contactTurn = (turnNumber: number): { askId: string; conversationId: string } => {
  openTurn(turnNumber);
  const conversationId = resolveOrCreateConversation(MAIN, {
    channel: 'imessage', provider: 'imessage', counterpartyId: CONTACT, counterpartyName: 'Coordinator', threadRoot: null,
  }) as string;
  const askId = insertMessage({
    agentId: MAIN, role: 'user', conversationId, turnNumber,
    content: fenceExternal('text message', 'a contact', 'Can you tell the owner the firm wants the shoot moved up?', { addressedToAgent: true }),
    lane: 'owner', channel: 'imessage', senderId: CONTACT, authorized: true,
    inboundMeta: JSON.stringify({ channel: 'imessage', relation: 'known_contact', sender: CONTACT, authorized: true }),
  } as never).id;
  const bag = turnContext(MAIN);
  if (bag) {
    bag.address = CONTACT_ADDRESS as never;
    bag.root = { kind: 'ask', id: askId, sourceMessageId: askId, conversationId };
  }
  return { askId, conversationId };
};
/** The turn took her request: that is what a delivery in her conversation could close. */
const claimAsk = (askId: string, turnNumber: number): void => {
  getDb().prepare(`UPDATE work SET state = 'claimed', claimed_by_turn = ? WHERE kind = 'ask' AND root_id = ?`).run(turnNumber, askId);
};
const askState = (askId: string): string | undefined =>
  (getDb().prepare(`SELECT state FROM work WHERE kind = 'ask' AND root_id = ?`).get(askId) as { state: string } | undefined)?.state;
const deliveryRows = (): Array<Record<string, unknown>> => getDb().prepare('SELECT * FROM deliveries').all() as Array<Record<string, unknown>>;
/** The owner writing, a step later than any raise written in the same second. */
const ownerWrite = (words: string): string => {
  const id = insertMessage({
    agentId: MAIN, role: 'user', content: words, channel: 'dashboard', senderId: 'owner', authorized: true,
    inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
  } as never).id;
  getDb().prepare('UPDATE messages SET created_at = created_at + 2000 WHERE id = ?').run(id);
  return id;
};

/** The words for the owner, and the sentences a dashboard tell answers with. */
const FOR_OWNER = 'Firm wants the shoot moved up to 12 March.';
const guidance = 'If you need an answer, call work_open(kind="task", assigned_to="user", title="<the question>").';
const asReply = (): string => `Recorded. Write it to ${getOwnerName()} as your reply on this turn. ${guidance}`;
const posted = (): string => `Posted on ${getOwnerName()}'s dashboard.`;
const nothingElse = (): string => `Nothing else reaches ${getOwnerName()} on this box.`;
const SAY_SO = 'If this could not wait, say so once in your message and name the channel that would have reached them'
  + ' (iMessage, texts or calls through the phone service, mail, or Teams, in Settings > Channels).';

beforeEach(() => {
  const db = getDb();
  // A closed ask names the delivery that closed it, so the two clear together in one deferred-keys unit.
  db.transaction(() => {
    db.pragma('defer_foreign_keys = ON');
    for (const table of ['work', 'work_events']) db.prepare(`DELETE FROM ${table}`).run();
  })();
  for (const table of ['raises', 'deliveries', 'messages', 'turns']) db.prepare(`DELETE FROM ${table}`).run();
  for (const key of ['initiative', 'user_presence', 'no_door_said', 'imessage_approved_senders']) {
    db.prepare('DELETE FROM config WHERE key = ?').run(key);
  }
  live.bridge = false;
  frames.list.length = 0;
  frames.onFrame = null;
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const asked = String(JSON.parse(init.body).prompt).toLowerCase();
    const embedding = WORDS.map((w) => (asked.includes(w) ? 1 : 0)).concat(0.01);
    return { ok: true, status: 200, json: async () => ({ embedding }), text: async () => '' } as unknown as Response;
  });
  setConfig('embedding_config', JSON.stringify({ provider: 'ollama', model: 'old-embedder' }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  endTurnContext(MAIN);
});

describe('a tell names only doors that exist', () => {
  it('a channel not set up on the box records nothing and names the doors that are', async () => {
    switchOn();
    openTurn(1);
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'call', why: 'costly' });
    expect(answer).toEqual({ content: 'Recorded nothing: call is not set up on this box; these are: dashboard.', isError: false });
    expect(raiseRows()).toEqual([]);
  });

  it('an iMessage tell records and says nothing has been sent yet, naming the send', async () => {
    switchOn();
    iMessageBox();
    openTurn(4);
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'imessage', why: 'costly' });
    expect(answer).toEqual({
      content: 'Recorded; nothing has been sent yet. Send it now with imessage_send to +15550009999.' + ' ' + guidance,
      isError: false,
    });
    expect(raiseRows()).toMatchObject([{ agent_id: MAIN, state: 'told', channel: 'imessage', why: 'costly', turn_number: 4 }]);
  });

  it("the owner's own turn is told on the dashboard as the reply of this turn", async () => {
    switchOn();
    openTurn(2);
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'costly' });
    expect(answer).toEqual({ content: `Recorded. Write it to ${getOwnerName()} as your reply on this turn. ${guidance}`, isError: false });
    expect(raiseRows()).toMatchObject([{ state: 'told', channel: 'dashboard' }]);
  });

  it('with the owner switch off an iMessage tell is still recorded', async () => {
    iMessageBox();
    openTurn(3);
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'imessage', why: 'costly' });
    expect(answer).toEqual({
      content: 'Recorded; nothing has been sent yet. Send it now with imessage_send to +15550009999.' + ' ' + guidance,
      isError: false,
    });
    expect(raiseRows()).toMatchObject([{ agent_id: MAIN, state: 'told', channel: 'imessage', why: 'costly', turn_number: 3 }]);
  });

  it('the tool door records a tell and says nothing has been sent yet', async () => {
    switchOn();
    iMessageBox();
    openTurn(6);
    expect(await text(MAIN, 'raise', { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'imessage', why: 'costly' }))
      .toBe('Recorded; nothing has been sent yet. Send it now with imessage_send to +15550009999.' + ' ' + guidance);
  });

  it('with the owner switch off the door records the tell and leaves the send alone', async () => {
    iMessageBox();
    openTurn(7);
    expect(await text(MAIN, 'raise', { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'imessage', why: 'costly' })).toBe(
      'Recorded; nothing has been sent yet. Send it now with imessage_send to +15550009999.' + ' ' + guidance,
    );
    const sent = await text(MAIN, 'imessage_send', { recipient: '+15550009999', message: 'hello' });
    expect(sent).not.toContain('NOT sent');
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(runMock.mock.calls[0])).toContain('+15550009999');
    expect(sent).not.toContain('raise');
    expect(sent).not.toContain('switch');
  });

  it('a helper cannot raise', async () => {
    // Row 9 (the primary-only gate) refuses with no error code, so the proof is its own sentence.
    const refused = toolResultOf(await run(HELPER, 'raise', { topic: 'x', decision: 'tell', channel: 'dashboard', why: 'y' }));
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain('raise is an owner-facing control reserved for the primary agent');
  });

  it('a tell about a stored memory counts as one look at it', async () => {
    switchOn();
    openTurn(5);
    const memory = await createEntry({ agentId: MAIN, type: 'fact', content: 'The dentist cleaning is booked for 9 in March.' });
    const before = looks(memory.id);
    await checkRaise(MAIN, { topic: 'Dentist cleaning moved to 9', decision: 'tell', channel: 'dashboard', why: 'he asked', about: [`vault:${memory.id}`] });
    expect(looks(memory.id)).toBe(before + 1);
  });
});

describe('a dashboard tell when the owner is Out', () => {
  it('the dashboard is questioned once while another door reaches the owner', async () => {
    switchOn();
    iMessageBox();
    out();
    openTurn(10);
    const first = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'costly' });
    expect(first.isError).toBe(false);
    expect(first.content.startsWith(`${getOwnerName()} is Out: not looking at the dashboard.`)).toBe(true);
    expect(first.content).toContain('imessage');
    expect(first.content).toContain('Repeat the same call to post it on the dashboard anyway.');
    expect(raiseRows()).toEqual([]);
    expect(frames.list).toEqual([]);
    const second = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'costly' });
    expect(second).toEqual({ content: asReply(), isError: false });
    expect(raiseRows()).toMatchObject([{ state: 'told', channel: 'dashboard' }]);
  });

  it('the second call of the same kind is not questioned again in words of its own', async () => {
    switchOn();
    iMessageBox();
    out();
    openTurn(11);
    const first = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'costly' });
    expect(first.content.startsWith(`${getOwnerName()} is Out:`)).toBe(true);
    const again = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'it costs money' });
    expect(again).toEqual({ content: asReply(), isError: false });
    expect(raiseRows()).toHaveLength(1);
  });

  it("the owner's own turn is never asked whether they are Out", async () => {
    switchOn();
    iMessageBox();
    out();
    openTurn(12);
    addressTurn(OWNER_ADDRESS as never);
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'costly' });
    expect(answer).toEqual({ content: asReply(), isError: false });
    expect(raiseRows()).toHaveLength(1);
  });

  it('when the dashboard is the only door the tell is recorded at once and says so', async () => {
    switchOn();
    out();
    openTurn(13);
    const first = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'costly' });
    expect(first).toEqual({ content: `${asReply()} ${nothingElse()} ${SAY_SO}`, isError: false });
    const second = await checkRaise(MAIN, { topic: 'Dentist cleaning moved to 9', decision: 'tell', channel: 'dashboard', why: 'he asked' });
    expect(second).toEqual({ content: `${asReply()} ${nothingElse()}`, isError: false });
    // The iMessage door goes up: the door list changed, and the dashboard is a choice again.
    iMessageBox();
    const third = await checkRaise(MAIN, { topic: 'Coordinator called twice', decision: 'tell', channel: 'dashboard', why: 'she asked' });
    expect(third.content.startsWith(`${getOwnerName()} is Out:`)).toBe(true);
    expect(third.content).toContain('imessage');
    live.bridge = false;
    const fourth = await checkRaise(MAIN, { topic: 'The invoice is due Friday', decision: 'tell', channel: 'dashboard', why: 'costly' });
    expect(fourth.content).toContain(`${nothingElse()} ${SAY_SO}`);
    expect(raiseRows()).toHaveLength(3);
  });

  it.each(['deliveries', 'work'])('failure writing %s rolls back the whole raise before broadcast', async (table) => {
    switchOn();
    iMessageBox();
    contactTurn(19);
    const db = getDb();
    db.exec(`CREATE TEMP TRIGGER break_post BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'injected'); END`);
    try {
      await expect(checkRaise(MAIN, { topic: 'New date', decision: 'tell', channel: 'dashboard', why: 'asked', message: FOR_OWNER, needs_reply: true })).rejects.toThrow();
      expect(raiseRows()).toHaveLength(0);
      expect(deliveryRows()).toHaveLength(0);
      expect(db.prepare('SELECT 1 FROM messages WHERE content = ?').get(FOR_OWNER)).toBeUndefined();
      expect(frames.list.some((f) => f.type === 'chat:message')).toBe(false);
    } finally { db.exec('DROP TRIGGER break_post'); }
  });

  it('words for the owner are posted on the dashboard without closing her request', async () => {
    switchOn();
    iMessageBox();
    const { askId, conversationId } = contactTurn(14);
    claimAsk(askId, 14);
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'the firm asked', message: FOR_OWNER, needs_reply: false });
    expect(answer).toEqual({ content: posted(), isError: false });
    const dashboardConversation = conversationFor({ agentId: MAIN, tool: 'raise', channel: 'dashboard', outcome: 'delivered' }) as string;
    expect(dashboardConversation).not.toBe(conversationId);
    const post = getDb().prepare(`SELECT id, conversation_id FROM messages WHERE content = ? AND role = 'assistant'`)
      .get(FOR_OWNER) as { id: string; conversation_id: string } | undefined;
    expect(post).toMatchObject({ conversation_id: dashboardConversation });
    expect(deliveryRows()).toMatchObject([{ agent_id: MAIN, tool: 'raise', channel: 'dashboard', outcome: 'delivered', message_id: post?.id, conversation_id: dashboardConversation }]);
    expect(frames.list.map((f) => f.type)).toContain('chat:message');
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM deliveries WHERE recipient_id = ?').get(CONTACT) as { n: number }).toEqual({ n: 0 });
    expect(askState(askId)).toBeDefined();
    expect(askState(askId)).not.toBe('done');
  });

  it('the post is recorded before its broadcast, so the dashboard seam adds nothing', async () => {
    switchOn();
    iMessageBox();
    frames.onFrame = (frame) => { recordDashboardDelivery({ ...frame, row: { lane: 'owner' } } as never); };
    const { askId } = contactTurn(15);
    claimAsk(askId, 15);
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'the firm asked', message: FOR_OWNER, needs_reply: false });
    expect(answer).toEqual({ content: posted(), isError: false });
    const rows = getDb().prepare(
      `SELECT tool FROM deliveries WHERE message_id = (SELECT id FROM messages WHERE content = ? AND role = 'assistant')`,
    ).all(FOR_OWNER) as Array<{ tool: string }>;
    expect(rows).toEqual([{ tool: 'raise' }]);
    expect(askState(askId)).not.toBe('done');
  });

  it('the note for the owner is not her reply, and stays on his dashboard when her turn ends', async () => {
    switchOn();
    iMessageBox();
    const { askId, conversationId } = contactTurn(16);
    claimAsk(askId, 16);
    const since = Date.now() - 1000;
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'the firm asked', message: FOR_OWNER, needs_reply: false });
    expect(answer).toEqual({ content: posted(), isError: false });
    expect(substantiveReplySince(MAIN, since)).toBe(false);
    const replyId = insertMessage({ agentId: MAIN, role: 'assistant', content: 'I have passed it on to the owner.', turnNumber: 16, conversationId }).id;
    getDb().prepare('UPDATE turns SET answer_message_id = ? WHERE agent_id = ? AND turn_number = ?').run(replyId, MAIN, 16);
    const { reclassified } = reclassifyTurnDrafts({ agentId: MAIN, turnNumber: 16 });
    expect(reclassified.map((r) => r.content)).not.toContain(FOR_OWNER);
    const note = getDb().prepare('SELECT display_kind FROM messages WHERE content = ?').get(FOR_OWNER) as { display_kind: string };
    expect(note.display_kind).not.toBe('working-note');
  });

  it('the words are posted even when nothing else reaches the owner on this box', async () => {
    switchOn();
    out();
    const { askId } = contactTurn(16);
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'the firm asked', message: FOR_OWNER, needs_reply: false });
    expect(answer).toEqual({ content: `${posted()} ${nothingElse()} ${SAY_SO}`, isError: false });
    expect(getDb().prepare(`SELECT COUNT(*) AS n FROM messages WHERE content = ? AND role = 'assistant'`).get(FOR_OWNER) as { n: number }).toEqual({ n: 1 });
    expect(deliveryRows()).toMatchObject([{ tool: 'raise', channel: 'dashboard' }]);
    expect(askState(askId)).not.toBe('done');
  });

  it('words that were not written are asked for, and nothing is recorded', async () => {
    switchOn();
    out();
    iMessageBox();
    openTurn(17);
    addressTurn(CONTACT_ADDRESS as never);
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'the firm asked' });
    expect(answer).toEqual({
      content: `Error: your reply on this turn goes to Coordinator, not to the dashboard. Put the words for ${getOwnerName()} in message.`,
      isError: true,
    });
    expect(raiseRows()).toEqual([]);
    expect(frames.list).toEqual([]);
  });

  it("with the owner's switch off the words are posted at once and nothing is asked", async () => {
    out();
    iMessageBox();
    const { askId } = contactTurn(18);
    const answer = await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'the firm asked', message: FOR_OWNER, needs_reply: false });
    expect(answer).toEqual({ content: posted(), isError: false });
    expect(askState(askId)).not.toBe('done');
  });
});

describe('what the agent brought him and why is read in one place', () => {
  const DAY = 86_400_000;
  /** The ledger saw an iMessage send leave this turn. */
  const ledgerRow = (id: string, turnNumber: number): void => {
    getDb().prepare(
      `INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome)
       VALUES (?, ?, ?, 'imessage_send', 'imessage', '+15550009999', 'delivered')`,
    ).run(id, MAIN, turnNumber);
  };

  it('a tell with no send is one line that says it was recorded and not sent', async () => {
    switchOn(); iMessageBox();
    openTurn(5);
    await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'imessage', why: 'costly' });
    const lines = raisedLines(MAIN, Date.now() - DAY, 5);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(' by imessage: Shoot moved up to 12 March. Why: costly.');
    expect(lines[0]).toContain('Recorded, not sent.');
    expect(lines[0]).toContain('No word from the owner since.');
  });

  it('the ledger row of that turn lifts the not-sent words', async () => {
    switchOn(); iMessageBox();
    openTurn(5);
    await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'imessage', why: 'costly' });
    expect(raisedLines(MAIN, Date.now() - DAY, 5)[0]).toContain('not sent');
    ledgerRow('d1', 5);
    const line = raisedLines(MAIN, Date.now() - DAY, 5)[0];
    expect(line).not.toContain('not sent');
    expect(line).toContain('Why: costly.');
  });

  it('his own words written after the tell end the line', async () => {
    switchOn(); iMessageBox();
    openTurn(5);
    await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'imessage', why: 'costly' });
    ledgerRow('d1', 5);
    ownerWrite('keep the 20th');
    expect(raisedLines(MAIN, Date.now() - DAY, 5)[0]).toContain('The owner\'s next message, which may be about this or about something else: "keep the 20th".');
  });

  it('a delivered send no tell accounts for is a second line, and the tell does not count it twice', async () => {
    switchOn(); iMessageBox();
    openTurn(5);
    await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'imessage', why: 'costly' });
    ledgerRow('d1', 5);
    openTurn(6);
    ledgerRow('d2', 6);
    const lines = raisedLines(MAIN, Date.now() - DAY, 5);
    expect(lines).toHaveLength(2);
    const tell = lines.find((l) => l.includes('Shoot moved up to 12 March'));
    expect(tell).toBeDefined();
    expect(tell).not.toContain('not sent');
    expect(lines.find((l) => l.includes(' by imessage: sent with imessage_send, no raise recorded.'))).toBeDefined();
  });

  it('the turn that carries the tell as its answer is not read as not sent, and one that does not is', async () => {
    switchOn(); iMessageBox();
    openTurn(7);
    await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'costly' });
    const dash = conversationFor({ agentId: MAIN, tool: 'raise', channel: 'dashboard', outcome: 'delivered' }) as string;
    const answer = insertMessage({
      agentId: MAIN, role: 'assistant', content: 'The shoot moved up to 12 March.', conversationId: dash, turnNumber: 7,
    }).id;
    getDb().prepare('UPDATE turns SET answer_message_id = ? WHERE agent_id = ? AND turn_number = 7').run(answer, MAIN);
    openTurn(8);
    await checkRaise(MAIN, { topic: 'Dentist cleaning moved to 9', decision: 'tell', channel: 'dashboard', why: 'he asked' });
    const lines = raisedLines(MAIN, Date.now() - DAY, 5);
    expect(lines).toHaveLength(2);
    expect(lines.find((l) => l.includes('Shoot moved up to 12 March'))).not.toContain('not sent');
    expect(lines.find((l) => l.includes('Dentist cleaning moved to 9'))).toContain('Recorded, not sent.');
  });

  it('on his own turn his door standing under the answer does not make the tell sent', async () => {
    switchOn(); iMessageBox();
    openTurn(9);
    const ownerConv = resolveOrCreateConversation(MAIN, {
      channel: 'imessage', provider: 'imessage', counterpartyId: '+15550009999', counterpartyName: 'Owner', threadRoot: null,
    }) as string;
    const src = insertMessage({
      agentId: MAIN, role: 'user', conversationId: ownerConv, turnNumber: 9,
      content: 'ok', channel: 'imessage', senderId: '+15550009999', authorized: true,
      inboundMeta: JSON.stringify({ channel: 'imessage', authorized: true, sender: '+15550009999', relation: 'owner' }),
    } as never).id;
    getDb().prepare('UPDATE turns SET source_message_id = ? WHERE agent_id = ? AND turn_number = 9').run(src, MAIN);
    await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'dashboard', why: 'costly' });
    const answer = insertMessage({
      agentId: MAIN, role: 'assistant', content: 'The shoot moved up to 12 March.', conversationId: ownerConv, turnNumber: 9,
    }).id;
    getDb().prepare('UPDATE turns SET answer_message_id = ? WHERE agent_id = ? AND turn_number = 9').run(answer, MAIN);
    const tell = raisedLines(MAIN, Date.now() - DAY, 5).find((l) => l.includes('Shoot moved up to 12 March'));
    expect(tell).toBeDefined();
    expect(tell).toContain('Recorded, not sent.');
  });

  it('the same entries come back as objects, newest first', async () => {
    switchOn(); iMessageBox();
    openTurn(5);
    await checkRaise(MAIN, { topic: 'Shoot moved up to 12 March', decision: 'tell', channel: 'imessage', why: 'costly' });
    ledgerRow('d1', 5);
    openTurn(6);
    ledgerRow('d2', 6);
    ownerWrite('keep the 20th');
    const entries = raised(MAIN, Date.now() - DAY, 5);
    expect(entries).toHaveLength(2);
    expect(entries[0].atMs).toBeGreaterThanOrEqual(entries[1].atMs);
    const tell = entries.find((e) => e.topic !== null);
    expect(tell).toMatchObject({
      channel: 'imessage', topic: 'Shoot moved up to 12 March', why: 'costly', sent: true, tool: null, reply: 'keep the 20th',
    });
    const send = entries.find((e) => e.tool !== null);
    expect(send).toMatchObject({
      channel: 'imessage', topic: null, why: null, sent: true, tool: 'imessage_send', reply: 'keep the 20th',
    });
  });
});
