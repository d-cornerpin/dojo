// An earlier tell of the same thing is read back before a second one is recorded: the call names what was already
// raised, whether it ever reached the owner, and what he wrote since, so the repeat is asked once instead of recorded
// twice in silence. A tell that shares neither a ref nor a topic with anything of the last 30 days records at once.
// A never stands on one thing only, a whole sentence the owner wrote; it covers a later message by that message's
// sender, or by a topic that reads alike, and by nothing the owner himself or an approved person sent.
// A tell the never covers is refused and records nothing, and only a whole sentence he wrote after it lifts it.
// On a look turn an `about` entry naming one of the page's labels records the ref saved for it; anywhere else a
// label stays as written.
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
const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { text } = await scratchDojo('raise');
const { getDb } = await import('../../db/connection.js');
const { openTurnContext, endTurnContext } = await import('../../agent/turn-context.js');
const { insertMessage, insertEngineEventIfAbsent } = await import('../../memory/message-store.js');
const { clearPlatformConfigCache } = await import('../../config/platform.js');
const { renderInstant } = await import('../../memory/message-stamp.js');
const { saveLookState } = await import('../look/state.js');
const { neverCovering } = await import('../raise/raises.js');

/** The word stub: one number per word, 1 when the embedded text holds the word, else 0. */
const WORDS = ['shoot', 'moved', 'march', 'dentist', 'cleaning'];

/** Two topics the stub gives the same vector, and two it gives vectors nothing in common. */
const PERMIT = 'Film permit for the campaign shoot must be filed';
const PERMIT_OTHER = 'The campaign shoot film permit has to be filed';
const PERMIT_FEE = 'The permit fee has to be paid today';
const DENTIST = 'Dentist booking moved';

const RECORDED = 'Recorded; nothing has been sent yet. Send it now with imessage_send to +15550009999. If you need an answer, call work_open(kind="task", assigned_to="user", title="<the question>").';
const TAIL = 'Raise it again only if something is new; repeat the same call to record it anyway.';
const RECORDED_NEVER = 'Recorded: you will not raise this again until Owner says otherwise.';
const NOT_HIS_WORDS = "These are not words Owner wrote to you. Quote a whole sentence of Owner's message in why.";
const DEALS = 'Promotions from the deals shop';
const STOP_DEALS = 'stop telling me about these promotions';
/** The refusal a covered tell gets: his words, the moment he wrote them, and the one way past it. */
const refused = (atMs: number): string => `Owner said not to raise this: "${STOP_DEALS}" (${renderInstant(atMs)}).`
  + ' It stays off until Owner says otherwise. If Owner has since said otherwise, quote that whole sentence in why.';

const setConfig = (key: string, value: string): void => {
  getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value);
};
/** The owner's switch for the agent acting on its own. */
const switchOn = (): void => setConfig('initiative', 'on');
const COORDINATOR = '+15550001111';
/** The box: the owner saved on iMessage, one approved contact, and the bridge running. */
const iMessageBox = (): void => {
  setConfig('imessage_approved_senders', JSON.stringify([
    { address: '+15550009999', name: 'Owner', is_primary: true, sharing_level: 'open_book' },
    { address: COORDINATOR, name: 'Coordinator', description: 'spring campaign', is_primary: false, sharing_level: 'project_only' },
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

interface RaiseRow { id: string; topic: string; channel: string | null; state: string; why: string | null; turn_number: number | null; atMs: number }
const raiseRows = (): RaiseRow[] => getDb().prepare(
  `SELECT id, topic, channel, state, why, turn_number, unixepoch(created_at) * 1000 AS atMs
     FROM raises ORDER BY created_at, rowid`,
).all() as RaiseRow[];
const raiseVectors = (): number =>
  (getDb().prepare(`SELECT COUNT(*) AS n FROM embeddings WHERE source_type = 'raise'`).get() as { n: number }).n;
/** A queued vector lands on its own time: a later read of the raise vectors waits for it. */
const waitForVector = (n: number): Promise<unknown> => vi.waitFor(() => { expect(raiseVectors()).toBe(n); });

const tell = (args: Record<string, unknown>): Promise<string> =>
  text(MAIN, 'raise', { decision: 'tell', channel: 'imessage', ...args });
const never = (args: Record<string, unknown>): Promise<string> =>
  text(MAIN, 'raise', { decision: 'never', ...args });
/** The word stub's own arithmetic, so a test can hand neverCovering the vector the stub would give these words. */
const stubVector = (words: string): Float32Array =>
  new Float32Array(WORDS.map((w) => (words.toLowerCase().includes(w) ? 1 : 0)).concat(0.01));

/** A message row a tell can be about: someone else's row, so it is never the owner's word. */
const refRow = (): string => insertMessage({
  agentId: MAIN, role: 'user', content: 'the thread I mean', channel: 'dashboard', senderId: 'someone', authorized: true,
  inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'user', authorized: true }),
} as never).id;
/** The owner writing, a step later than any raise written in the same second. */
const ownerWrite = (words: string): string => {
  const id = insertMessage({
    agentId: MAIN, role: 'user', content: words, channel: 'dashboard', senderId: 'owner', authorized: true,
    inboundMeta: JSON.stringify({ channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }),
  } as never).id;
  getDb().prepare('UPDATE messages SET created_at = created_at + 2000 WHERE id = ?').run(id);
  return id;
};
/** Mail from the deals shop: the same sender, row after row. */
const dealMail = (): string => insertMessage({
  agentId: MAIN, role: 'user', content: '[SOURCE: GMAIL NOTIFICATION] promo', channel: 'email', senderId: 'deals@example.com',
} as never).id;
/** An iMessage row from the Coordinator, one sender on the box's approved list. */
const coordinatorRow = (words: string): string => insertMessage({
  agentId: MAIN, role: 'user',
  content: fenceExternal('text message', 'a contact', words, { addressedToAgent: true }),
  lane: 'owner', channel: 'imessage', senderId: COORDINATOR, authorized: true,
  inboundMeta: JSON.stringify({ channel: 'imessage', relation: 'known_contact', sender: COORDINATOR, authorized: true }),
} as never).id;

beforeEach(() => {
  const db = getDb();
  for (const table of ['raises', 'deliveries', 'messages', 'turns']) db.prepare(`DELETE FROM ${table}`).run();
  for (const key of ['initiative', 'user_presence', 'no_door_said', 'imessage_approved_senders', 'look_state']) {
    db.prepare('DELETE FROM config WHERE key = ?').run(key);
  }
  // The owner's name, so the question's sentence is the one this file reads.
  setConfig('owner_name', 'Owner');
  clearPlatformConfigCache();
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

describe('a repeat is questioned', () => {
  it('a second tell on the same ref is asked once, and repeating the call records it', async () => {
    switchOn(); iMessageBox();
    openTurn(1);
    const ref = refRow();
    expect(await tell({ topic: PERMIT, why: 'the clerk asked', about: [ref] })).toBe(RECORDED);
    await waitForVector(1);
    // A new turn, another topic: the shared ref alone says this is the same thing.
    openTurn(2);
    const asked = await tell({ topic: PERMIT_FEE, why: 'the clerk asked again', about: [ref] });
    const first = raiseRows()[0];
    expect(asked).toBe(
      `You already raised this on ${renderInstant(first.atMs)} by imessage: "${PERMIT}".`
      + ' It was recorded but not sent.'
      + ` No word from Owner since. ${TAIL}`,
    );
    expect(raiseRows()).toHaveLength(1);
    expect(await tell({ topic: PERMIT_FEE, why: 'the clerk asked again', about: [ref] })).toBe(RECORDED);
    expect(raiseRows()).toHaveLength(2);
  });

  it('a tell whose send the ledger saw is not called a never', async () => {
    switchOn(); iMessageBox();
    openTurn(5);
    const ref = refRow();
    expect(await tell({ topic: PERMIT, why: 'the clerk asked', about: [ref] })).toBe(RECORDED);
    await waitForVector(1);
    getDb().prepare(
      `INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome)
       VALUES ('d1', ?, 5, 'imessage_send', 'imessage', '+15550009999', 'delivered')`,
    ).run(MAIN);
    openTurn(6);
    const asked = await tell({ topic: PERMIT, why: 'the clerk asked again', about: [ref] });
    expect(asked.startsWith('You already raised this on ')).toBe(true);
    expect(asked).not.toContain('not sent');
    expect(asked).toContain('No word from Owner since.');
  });

  it('after the question the next tell on the same thing is recorded whatever its wording', async () => {
    switchOn(); iMessageBox();
    openTurn(1);
    const ref = refRow();
    expect(await tell({ topic: PERMIT, why: 'the clerk asked', about: [ref] })).toBe(RECORDED);
    await waitForVector(1);
    openTurn(2);
    expect((await tell({ topic: PERMIT_FEE, why: 'the clerk asked again', about: [ref] }))
      .startsWith('You already raised this on ')).toBe(true);
    expect(await tell({ topic: PERMIT_FEE, why: 'it costs money', about: [ref] })).toBe(RECORDED);
    expect(raiseRows()).toHaveLength(2);
  });

  it('what he wrote since the earlier raise is said back in the question', async () => {
    switchOn(); iMessageBox();
    openTurn(1);
    const ref = refRow();
    expect(await tell({ topic: PERMIT, why: 'the clerk asked', about: [ref] })).toBe(RECORDED);
    await waitForVector(1);
    openTurn(2);
    expect(await tell({ topic: PERMIT_FEE, why: 'the clerk asked again', about: [ref] }))
      .toContain('No word from Owner since.');
    ownerWrite('keep the 20th');
    openTurn(3);
    const asked = await tell({ topic: PERMIT_FEE, why: 'the clerk asked once more', about: [ref] });
    expect(asked).toContain('The owner\'s next message, which may be about this or about something else: "keep the 20th".');
    expect(asked).not.toContain('No word from');
  });

  it('a tell whose topic is the same thing in other words is asked once', async () => {
    switchOn(); iMessageBox();
    openTurn(1);
    expect(await tell({ topic: PERMIT, why: 'the clerk asked' })).toBe(RECORDED);
    await waitForVector(1);
    openTurn(2);
    const asked = await tell({ topic: PERMIT_OTHER, why: 'the clerk asked again' });
    expect(asked.startsWith('You already raised this on ')).toBe(true);
    expect(asked).toContain(` by imessage: "${PERMIT}". `);
    expect(await tell({ topic: PERMIT_OTHER, why: 'the clerk asked again' })).toBe(RECORDED);
    expect(raiseRows()).toHaveLength(2);
  });

  it('a tell that shares no ref and no word with an earlier one is recorded at once', async () => {
    switchOn(); iMessageBox();
    openTurn(1);
    expect(await tell({ topic: PERMIT, why: 'the clerk asked' })).toBe(RECORDED);
    await waitForVector(1);
    openTurn(2);
    expect(await tell({ topic: DENTIST, why: 'the office called' })).toBe(RECORDED);
    expect(raiseRows()).toHaveLength(2);
  });

  it('with the embedder down a new tell is recorded at once and nothing throws', async () => {
    switchOn(); iMessageBox();
    vi.stubGlobal('fetch', async () => (
      { ok: false, status: 500, json: async () => ({}), text: async () => 'embedder down' } as unknown as Response
    ));
    openTurn(1);
    expect(await tell({ topic: 'A new thing the owner has not heard', why: 'the clerk asked' })).toBe(RECORDED);
    expect(raiseRows()).toHaveLength(1);
  });

  it('a tell older than the newest two hundred is not read for the repeat question', async () => {
    switchOn(); iMessageBox();
    const ref = refRow();
    const ins = getDb().prepare(
      `INSERT INTO raises (id, agent_id, topic, refs, state, channel, why, turn_number, created_at)
       VALUES (?, ?, ?, ?, 'told', 'dashboard', 'older', NULL, datetime('now', ?))`,
    );
    getDb().transaction(() => {
      for (let i = 0; i < 200; i++) ins.run(`old-${i}`, MAIN, `Old raise number ${i} about the yard`, '[]', '-1 day');
      ins.run('oldest', MAIN, 'The doorbell battery was bought', JSON.stringify([`msg:${ref}`]), '-2 days');
    })();
    openTurn(1);
    expect(await tell({ topic: 'A doorbell battery has to be bought', why: 'the shop called', about: [ref] })).toBe(RECORDED);
    expect(raiseRows()).toHaveLength(202);
  });
});

describe('a never is kept', () => {
  it('a never is first asked, with the topic beside his sentence, and the right topic then records at once', async () => {
    const HOSPITAL = 'The hospital text about a relative';
    ownerWrite(STOP_DEALS);
    openTurn(1);
    const asked = await never({ topic: HOSPITAL, why: STOP_DEALS });
    expect(raiseRows()).toHaveLength(0);
    expect(asked).toContain(`"${HOSPITAL}"`);
    expect(asked).toContain(`"${STOP_DEALS}"`);
    expect(await never({ topic: DEALS, why: STOP_DEALS })).toBe(RECORDED_NEVER);
    expect(raiseRows()).toMatchObject([{ state: 'never', topic: DEALS }]);
  });

  it('a never asked once is recorded when the topic comes back in other words', async () => {
    ownerWrite(STOP_DEALS);
    openTurn(1);
    await never({ topic: DEALS, why: STOP_DEALS });
    expect(await never({ topic: 'Offers from the deals shop', why: STOP_DEALS })).toBe(RECORDED_NEVER);
    expect(raiseRows()).toHaveLength(1);
  });

  it('the same never called twice records on the second call', async () => {
    ownerWrite(STOP_DEALS);
    openTurn(1);
    expect(await never({ topic: DEALS, why: STOP_DEALS })).toContain('Nothing recorded yet.');
    expect(await never({ topic: DEALS, why: STOP_DEALS })).toBe(RECORDED_NEVER);
    expect(raiseRows()).toHaveLength(1);
  });

  it('a never quoting words the owner never wrote is refused, and nothing is recorded', async () => {
    const first = dealMail();
    expect(await never({ about: [first], topic: DEALS, why: STOP_DEALS })).toBe(NOT_HIS_WORDS);
    expect(raiseRows()).toHaveLength(0);
  });

  it("the owner's own sentence records a never that holds his words, with no door", async () => {
    const first = dealMail();
    ownerWrite(STOP_DEALS);
    expect(await never({ about: [first], topic: DEALS, why: STOP_DEALS })).toBe(RECORDED_NEVER);
    const rows = raiseRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].state).toBe('never');
    expect(rows[0].channel).toBe(null);
    expect(rows[0].why).toBe(STOP_DEALS);
  });

  it('a later message from the sender the never covered is covered by it', async () => {
    const first = dealMail();
    const second = dealMail();
    ownerWrite(STOP_DEALS);
    expect(await never({ about: [first], topic: DEALS, why: STOP_DEALS })).toBe(RECORDED_NEVER);
    const hit = await neverCovering(MAIN, [`msg:${second}`], null);
    expect(hit?.id).toBe(raiseRows()[0].id);
    expect(hit?.why).toBe(STOP_DEALS);
  });

  it('a topic that reads like the never is covered without a ref', async () => {
    const first = dealMail();
    ownerWrite(STOP_DEALS);
    expect(await never({ about: [first], topic: DEALS, why: STOP_DEALS })).toBe(RECORDED_NEVER);
    await waitForVector(1);
    const hit = await neverCovering(MAIN, [], stubVector('The deals shop promotions again'));
    expect(hit?.id).toBe(raiseRows()[0].id);
    expect(hit?.why).toBe(STOP_DEALS);
  });

  it("the owner's own row and an empty ref list find no never", async () => {
    // The never names one of the owner's own rows, so only the owner judge can keep the second one from matching it.
    const his = ownerWrite(STOP_DEALS);
    const another = ownerWrite(STOP_DEALS);
    expect(await never({ about: [his], topic: DEALS, why: STOP_DEALS })).toBe(RECORDED_NEVER);
    expect(await neverCovering(MAIN, [`msg:${another}`], null)).toBeNull();
    expect(await neverCovering(MAIN, [], null)).toBeNull();
  });

  it('a never about an approved contact does not cover everything that contact sends', async () => {
    iMessageBox();
    const herFirst = coordinatorRow('The firm asks him to lunch on Thursday');
    const herSecond = coordinatorRow('She says the place is booked for noon');
    const stopLunch = 'stop telling me about her lunch invites';
    ownerWrite(stopLunch);
    expect(await never({ about: [herFirst], topic: 'Lunch invites', why: stopLunch })).toBe(RECORDED_NEVER);
    // No wait for a vector here: this topic is too short to ever get one, so only the sender arm could cover it.
    expect(await neverCovering(MAIN, [`msg:${herSecond}`], stubVector('Shoot moved up to 12 March'))).toBeNull();
  });
});

describe('a tell under a never', () => {
  it('a tell about the sender the never covered is refused, and the same call repeated is refused again', async () => {
    const first = dealMail();
    const second = dealMail();
    ownerWrite(STOP_DEALS);
    expect(await never({ about: [first], topic: DEALS, why: STOP_DEALS })).toBe(RECORDED_NEVER);
    const stopped = raiseRows()[0];
    expect(await tell({ topic: DEALS, why: 'the shop wrote again', about: [second] })).toBe(refused(stopped.atMs));
    expect(await tell({ topic: DEALS, why: 'the shop wrote again', about: [second] })).toBe(refused(stopped.atMs));
    expect(raiseRows().filter((r) => r.state === 'told')).toHaveLength(0);
  });

  it('a tell with no ref whose topic reads like the never is refused too', async () => {
    const first = dealMail();
    ownerWrite(STOP_DEALS);
    expect(await never({ about: [first], topic: DEALS, why: STOP_DEALS })).toBe(RECORDED_NEVER);
    await waitForVector(1);
    expect(await tell({ topic: 'The deals shop promotions again', why: 'the shop wrote again' }))
      .toBe(refused(raiseRows()[0].atMs));
  });

  it('a whole sentence the owner wrote after the never lifts it, and the tell is recorded', async () => {
    switchOn(); iMessageBox();
    const first = dealMail();
    const second = dealMail();
    ownerWrite(STOP_DEALS);
    expect(await never({ about: [first], topic: DEALS, why: STOP_DEALS })).toBe(RECORDED_NEVER);
    const again = 'tell me about the deals shop again';
    ownerWrite(again);
    openTurn(1);
    expect(await tell({ topic: DEALS, why: again, about: [second] })).toContain('would lift that');
    expect(await tell({ topic: DEALS, why: again, about: [second] })).toBe(RECORDED);
    expect(raiseRows().filter((r) => r.state === 'never')).toHaveLength(0);
    expect(raiseRows().filter((r) => r.state === 'told')).toHaveLength(1);
  });

  // A guard as in the first tell tests: this refusal is the owner's hold on a raise, never on a send to him.
  it('the never leaves an imessage send to the owner alone', async () => {
    iMessageBox();
    openTurn(2);
    const first = dealMail();
    ownerWrite(STOP_DEALS);
    await never({ about: [first], topic: DEALS, why: STOP_DEALS });
    expect(await never({ about: [first], topic: DEALS, why: STOP_DEALS })).toBe(RECORDED_NEVER);
    const sent = await text(MAIN, 'imessage_send', { recipient: '+15550009999', message: 'the deals shop has promotions again' });
    expect(sent).not.toContain('NOT sent');
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(runMock.mock.calls[0])).toContain('+15550009999');
    expect(sent).not.toContain('said not to raise this');
    expect(sent).not.toContain('quote that whole sentence');
  });
});

describe('a look label in about', () => {
  /** The row that started a look turn: an engine event whose intent is look. */
  const lookPage = (): string => insertEngineEventIfAbsent({
    agentId: MAIN, content: '[SOURCE: LOOK] x', originIntent: 'look', work: null,
  })!.id;
  /** A look still in flight, whose page saved these labels. */
  const pageSaved = (labels: Record<string, string>): void => saveLookState({
    armed: true,
    cursors: { msgSeq: 7, vaultAt: '2026-12-10 12:00:00', vaultId: 'v7' },
    lastLookAt: 0,
    inFlight: {
      cursors: { msgSeq: 7, vaultAt: '2026-12-10 12:00:00', vaultId: 'v7' },
      labels,
    },
  });
  const refsOfLast = (): string[] => JSON.parse(
    (getDb().prepare('SELECT refs FROM raises ORDER BY rowid DESC LIMIT 1').get() as { refs: string | null }).refs ?? '[]',
  );

  it('on a look turn the label records the ref saved for it', async () => {
    switchOn(); iMessageBox();
    const stored = refRow();
    pageSaved({ c1: `msg:${stored}` });
    openTurnContext(MAIN).triggerMessageId = lookPage();
    expect(await tell({ topic: PERMIT, why: 'the page showed it', about: ['[c1]'] })).toBe(RECORDED);
    expect(refsOfLast()).toEqual([`msg:${stored}`]);
  });

  it('a label the page never saved stays as written', async () => {
    switchOn(); iMessageBox();
    pageSaved({ c1: `msg:${refRow()}` });
    openTurnContext(MAIN).triggerMessageId = lookPage();
    expect(await tell({ topic: DENTIST, why: 'the office called', about: ['[c9]'] })).toBe(RECORDED);
    expect(refsOfLast()).toEqual(['[c9]']);
  });

  it('outside a look turn a label stays as written', async () => {
    switchOn(); iMessageBox();
    pageSaved({ c1: `msg:${refRow()}` });
    openTurnContext(MAIN).triggerMessageId = ownerWrite('hello there, a normal message');
    expect(await tell({ topic: PERMIT, why: 'the clerk asked', about: ['[c1]'] })).toBe(RECORDED);
    expect(refsOfLast()).toEqual(['[c1]']);
  });
});
