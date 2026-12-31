// A promise the agent made for someone else is that person's work, not the agent's: its row stays open while the
// promise is open, its engine event survives the serve boundary, and the Dojo's own door reads it as the asker.
// And a promise with a time brings the agent back to decide again: the owed clock writes its one due event, once.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const wake = vi.hoisted(() => vi.fn(async (_agentId: string, _content: string) => 'ran'));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: wake }) }));
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
// Only what a call session needs to be built and ended here without the network: the hang-up REST call and the codec.
const endCallMock = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock('../../../twilio/client.js', () => ({ endCall: endCallMock }));
vi.mock('../../../twilio/audio-codec.js', () => ({
  decodeTwilioFrame: vi.fn(), chunkForTwilio: vi.fn(),
  muLawEncode: vi.fn(), float32ToInt16At8k: vi.fn(), createBiquadState: () => ({}),
  applyAntiAliasLP: vi.fn(),
}));
const { scratchDojo, MAIN } = await import('../../tools/__tests__/scratch-dojo.js');
const { text } = await scratchDojo('promise');
const { getDb } = await import('../../../db/connection.js');

const { insertMessage, insertEngineEventIfAbsent, claimEngineEventByRowid } = await import('../../../memory/message-store.js');
const { dueOf, nextOwed, armOwedClock, stoppedRequestsOf } = await import('../owed.js');
const { openTurnContext, endTurnContext } = await import('../../turn-context.js');
const { computeTurnAddress } = await import('../turn-address.js');
const { resolveServedWork } = await import('../stale-work-ids.js');
const { spentTask } = await import('../work-lineage.js');
const { retireSpentEngineEvents, recordEngineEventDeliveryFailure, getPendingEngineEvent } = await import('../counterparty.js');
const { markTurnsTerminated } = await import('../turn-record.js');
const { renderInstant } = await import('../../../memory/message-stamp.js');
const { tsToMs } = await import('../../../work/tracker-view.js');
const { askerOf } = await import('../../../work/done/asker.js');
const { dismissCommitment, openObligations } = await import('../../../work/store.js');
const { gatesForCall } = await import('../../tools/gates.js');
const { activeRuns } = await import('../../shared-state.js');
const { getOwnerName } = await import('../../../config/platform.js');
const { evaluateGate } = await import('../../tools/gate-eval.js');
const { NOTHING_RAN } = await import('../../engine-lines.js');
const { CallSession, registerCallSession, endCallSession } = await import('../../../twilio/call-session.js');

const CONTACT = '+15550001111';
const OWNER_ASK = 'will you look at the permit';
const CONTACT_ASK = 'is the roof quote ready';
const PROMPT_ASK = 'nothing was asked, the agent thought of it';

/** The person's request as the turn that answers it: the promise is rooted in it. */
function askOf(kind: 'owner' | 'contact', content: string): { id: string; sourceMessageId: string; conversationId: string } {
  const owner = kind === 'owner';
  const m = insertMessage({
    agentId: MAIN, role: 'user', content, channel: owner ? 'dashboard' : 'imessage',
    senderId: owner ? 'owner' : CONTACT, authorized: true,
    inboundMeta: JSON.stringify(owner
      ? { channel: 'dashboard', accountKind: 'agent', authorized: true, relation: 'owner' }
      : { channel: 'imessage', authorized: true, sender: CONTACT, relation: 'known_contact' }),
  });
  return { id: m.id, sourceMessageId: m.id, conversationId: (getDb().prepare('SELECT conversation_id FROM messages WHERE id = ?').get(m.id) as { conversation_id: string } | undefined)?.conversation_id ?? '' };
}

/** A time as the tool reads it: the Mac's own clock, no zone. */
function local(ms: number): string {
  const d = new Date(ms), p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** The agent's own promise, made in the turn whose root is `root`, as its id; `when` is the time it asks for. */
async function promiseMadeIn(
  turnNumber: number,
  description: string,
  root: { kind: 'ask'; id: string; sourceMessageId: string; conversationId: string } | null,
  when?: string,
): Promise<string> {
  const ctx = openTurnContext(MAIN);
  ctx.turnNumber = turnNumber;
  ctx.root = root;
  const out = await text(MAIN, 'work_open', when === undefined
    ? { kind: 'commitment', description }
    : { kind: 'commitment', description, when });
  // A time is kept either way: named while it is still ahead, and read as already gone when it is not. Each of
  // those two answers is pinned in its own case; this one only says the promise was recorded with the time.
  expect(out).toMatch(when === undefined
    ? /\[OK]/
    : /It comes back to you at|has already passed, so it comes back to you soon after this turn ends/);
  const row = getDb().prepare('SELECT id FROM work WHERE kind = ? AND agent_id = ? AND title = ?')
    .get('commitment', MAIN, description) as { id: string } | undefined;
  return row?.id ?? '';
}

/** What the tool door's gates answer for this call: the first refusal's words, or null when every gate lets it through. */
async function refusalOf(name: string, args: Record<string, unknown> = {}): Promise<string | null> {
  const resolveRef = (ref: string): { id: string; createdBy: string | null; label: string } | null => {
    const r = getDb().prepare('SELECT id, created_by, name FROM agents WHERE id = ?').get(ref) as
      | { id: string; created_by: string | null; name: string } | undefined;
    return r ? { id: r.id, createdBy: r.created_by, label: r.name } : null;
  };
  for (const gate of gatesForCall(name, args)) {
    const out = await evaluateGate(gate, { agentId: MAIN, name, args, resolveRef });
    if (!out.verdict.allowed) return out.verdict.blockedMessage ?? out.verdict.reason;
  }
  return null;
}

/** The engine turn that serves the promise `taskId`. */
function engineTurnServing(taskId: string): void {
  const ctx = openTurnContext(MAIN);
  ctx.address = computeTurnAddress({
    counterparty: { kind: 'user', name: 'the neighbour', relation: 'known_contact', channel: 'imessage', senderId: null, threadId: null, senderIsAgent: false },
    isEngineTurn: true, inboundChannel: null, inboundContext: null, autoRoutes: true,
  });
  ctx.servedWork = resolveServedWork(taskId, null);
}

/** One promise, one title: every case here opens it through the tool. */
const PROMISE = 'call the roofer back';
/** The tool's answer for this promise. The turn is left open, so the same turn can call again. */
async function openedWith(when?: string): Promise<string> {
  const ctx = openTurnContext(MAIN);
  ctx.turnNumber = 1;
  ctx.root = null;
  return text(MAIN, 'work_open', when === undefined
    ? { kind: 'commitment', description: PROMISE }
    : { kind: 'commitment', description: PROMISE, when });
}
const row = (): { id: string; state: string; due: number | null } | undefined => getDb().prepare(
  'SELECT id, state, next_attempt_at AS due FROM work WHERE kind = ? AND agent_id = ? AND title = ?')
  .get('commitment', MAIN, PROMISE) as { id: string; state: string; due: number | null } | undefined;
const sql = (statement: string, ...args: unknown[]): void => { getDb().prepare(statement).run(...args); };

let contactPromise = '';
let ownerPromise = '';
let promptPromise = '';

// One whole second, three days apart: the owed clock's storm guard counts wakes per agent in module state that a
// test file shares between its cases.
let start = Math.ceil(Date.now() / 1000) * 1000;
// The call a case leaves standing, so the next one never starts inside it.
let openCallSid: string | null = null;

beforeEach(() => {
  start += 3 * 86_400_000;
  vi.useFakeTimers({ now: start });
  for (const table of ['work_events', 'work', 'messages', 'deliveries', 'turns']) getDb().prepare(`DELETE FROM ${table}`).run();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('initiative', 'on')").run();
  contactPromise = '';
  ownerPromise = '';
  promptPromise = '';
  wake.mockReset();
  wake.mockImplementation(async (id: string) => {
    getDb().prepare("UPDATE messages SET served_by_turn = 1 WHERE agent_id = ? AND lane = 'events' AND served_by_turn IS NULL").run(id);
    return 'ran';
  });
});

afterEach(() => {
  if (openCallSid) { endCallSession(openCallSid, 'test'); openCallSid = null; }
  endTurnContext(MAIN);
  activeRuns.delete(MAIN);
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('a promise with a time', () => {
  it('is open work while it stands, and spent once it is dropped', async () => {
    contactPromise = await promiseMadeIn(1, CONTACT_ASK, { kind: 'ask', ...askOf('contact', CONTACT_ASK) });
    expect(spentTask(contactPromise)).toBeNull();
    dismissCommitment(contactPromise, { agentId: MAIN, reason: 'no longer needed' });
    expect(spentTask(contactPromise)).not.toBeNull();
  });

  it('leaves its engine event on its way, and retires it once the promise is dropped', async () => {
    contactPromise = await promiseMadeIn(1, CONTACT_ASK, { kind: 'ask', ...askOf('contact', CONTACT_ASK) });
    const ev = insertEngineEventIfAbsent({
      agentId: MAIN, content: '[SOURCE: PROMISE DUE] x', originIntent: 'promise_due',
      work: { taskId: contactPromise, runId: null, rootKind: null, rootId: null },
    });
    expect(ev).not.toBeNull();
    expect(retireSpentEngineEvents(MAIN)).toBe(0);
    expect((getDb().prepare('SELECT swept_at FROM messages WHERE id = ?').get(ev!.id) as { swept_at: number | null }).swept_at).toBeNull();
    dismissCommitment(contactPromise, { agentId: MAIN, reason: 'no longer needed' });
    expect(retireSpentEngineEvents(MAIN)).toBe(1);
  });

  it('names its own asker, and the owner for a promise made in his own turn with no ask', async () => {
    const contact = askOf('contact', CONTACT_ASK);
    contactPromise = await promiseMadeIn(1, CONTACT_ASK, { kind: 'ask', ...contact });
    ownerPromise = await promiseMadeIn(2, OWNER_ASK, { kind: 'ask', ...askOf('owner', OWNER_ASK) });
    promptPromise = await promiseMadeIn(3, PROMPT_ASK, null);

    expect(askerOf(contactPromise)).toMatchObject({ kind: 'person', owner: false, senderId: CONTACT });
    expect(askerOf(ownerPromise)).toMatchObject({ kind: 'person', owner: true });
    expect(askerOf(promptPromise)).toMatchObject({ kind: 'person', owner: true });
  });

  it('opens the Dojo only for the promise the owner asked for', async () => {
    const SWITCH = { channel: 'no-such-channel', enabled: false };
    contactPromise = await promiseMadeIn(1, CONTACT_ASK, { kind: 'ask', ...askOf('contact', CONTACT_ASK) });
    ownerPromise = await promiseMadeIn(2, OWNER_ASK, { kind: 'ask', ...askOf('owner', OWNER_ASK) });

    engineTurnServing(contactPromise);
    const refused = await refusalOf('set_channel', SWITCH);
    expect(refused).toContain(NOTHING_RAN);
    expect(refused).toContain('runs work someone else asked for');
    engineTurnServing(ownerPromise);
    expect(await refusalOf('set_channel', SWITCH)).toBeNull();
  });
});

describe('opening a promise with a time', () => {
  it('keeps the time it was given and says when it comes back', async () => {
    const at = Date.now() + 2 * 86_400_000;
    expect(await openedWith(local(at))).toContain('It comes back to you at');
    expect(row()?.due).toBe(at - (at % 60_000));
  });

  it('a time it cannot read leaves the promise without one, and the same turn can give it one', async () => {
    expect(await openedWith('soon')).toContain('could not be read, so this promise has no time');
    expect(row()).toMatchObject({ state: 'open', due: null });
    const at = Date.now() + 3_600_000;
    await text(MAIN, 'work_open', { kind: 'commitment', description: PROMISE, when: local(at) });
    const rows = getDb().prepare("SELECT COUNT(*) AS n FROM work WHERE kind = 'commitment' AND agent_id = ?").get(MAIN) as { n: number };
    expect(rows.n).toBe(1);
    expect(row()?.due).toBe(at - (at % 60_000));
  });

  it('a time already gone comes back soon after this turn ends', async () => {
    const at = Date.now() - 3_600_000;
    expect(await openedWith(local(at))).toContain('has already passed');
    expect(row()?.due).toBe(at - (at % 60_000));
  });

  it("with the owner's switch off it keeps no time and stays in the open work", async () => {
    getDb().prepare("DELETE FROM config WHERE key = 'initiative'").run();
    const out = await openedWith(local(Date.now() + 2 * 86_400_000));
    const r = row();
    expect(r).toMatchObject({ state: 'open', due: null });
    expect(out).toBe(`Recorded. The owner's switch for acting on your own is off, so this will not bring you back at that time; `
      + `it stays in your open work. Tell the person you will come back to them once ${getOwnerName()} has answered, not at a set time. id ${r?.id}.`);
    expect(openObligations(MAIN).some((o) => o.id === r?.id)).toBe(true);
  });

  it('a promise with no time gets none and says so', async () => {
    expect(await openedWith()).toBe(`[OK] Recorded: ${PROMISE} (id ${row()?.id}). It stays open until you deliver it or drop it.`
      + ' It has no time, so nothing brings you back to it: give it one with `when` (same description), or deliver it in this turn.');
    expect(row()?.due).toBeNull();
  });

  it('said again without its time, a promise that has one is not told that nothing brings it back', async () => {
    await openedWith(local(Date.now() + 3_600_000));
    expect(await openedWith()).toBe(`[OK] Recorded: ${PROMISE} (id ${row()?.id}). It stays open until you deliver it or drop it.`);
    expect(row()?.due).not.toBeNull();
  });
});

describe("a promise's time is read by the one owed reader", () => {
  /** A promise row with its time, written by hand. */
  const promiseWithTime = (nextAttempt: number | null, state = 'open', closedAt: number | null = null): string => {
    getDb().prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes,
        closes_thread, opened_at, updated_at, next_attempt_at, closed_at)
      VALUES ('cmt:due', 'commitment', ?, 'owner', 'none', 'none', ?, 'promise', 0, 0, ?, ?, ?, ?)`)
      .run(MAIN, state, Date.now(), Date.now(), nextAttempt, closedAt);
    return 'cmt:due';
  };
  /** The promise's engine event, written by hand; its seq is the claim's target. */
  const dueEventOf = (taskId: string): number => insertEngineEventIfAbsent({
    agentId: MAIN, content: '[SOURCE: PROMISE DUE] x', originIntent: 'promise_due',
    work: { taskId, runId: null, rootKind: null, rootId: null },
  })!.seq;

  it('a promise due now with no event is owed', () => {
    promiseWithTime(Date.now() - 1000);
    expect(dueOf(MAIN).now).toBe(true);
  });

  it('a promise whose event a turn has claimed is not owed (guard)', () => {
    sql('UPDATE messages SET served_by_turn = 1 WHERE seq = ?', dueEventOf(promiseWithTime(Date.now() - 1000)));
    expect(dueOf(MAIN).now).toBe(false);
  });

  it('a promise whose claimed event ended with its turn is owed again', () => {
    sql('UPDATE messages SET served_by_turn = 1 WHERE seq = ?', dueEventOf(promiseWithTime(Date.now() - 1000)));
    sql("INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered) VALUES (?, 1, datetime('now'), datetime('now'), 'unknown', 0)", MAIN);
    expect(dueOf(MAIN).now).toBe(true);
  });

  it('a promise stranded by a Stop is owed', () => {
    sql("INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered) VALUES (?, 100, datetime('now'), datetime('now'), 'stop', 0)", MAIN);
    sql('UPDATE messages SET created_at = created_at - 10000 WHERE seq = ?', dueEventOf(promiseWithTime(Date.now() - 1000)));
    expect(dueOf(MAIN).now).toBe(true);
  });

  it('a promise past its event life is owed', () => {
    sql('UPDATE messages SET created_at = created_at - 7 * 3600000 WHERE seq = ?', dueEventOf(promiseWithTime(Date.now() - 1000)));
    expect(dueOf(MAIN).now).toBe(true);
  });

  it('a promise due later is not owed now, and names its time', () => {
    const due = Date.now() + 2 * 86_400_000;
    promiseWithTime(due);
    expect(dueOf(MAIN)).toEqual({ now: false, next: due });
  });

  it('a closed promise with a past time is not owed (guard)', () => {
    promiseWithTime(Date.now() - 1000, 'abandoned', Date.now());
    expect(dueOf(MAIN).now).toBe(false);
  });

  it('a promise due now is owed while another of the agent messages is mid-turn', () => {
    promiseWithTime(Date.now() - 1000);
    const other = insertMessage({ agentId: MAIN, role: 'assistant', content: 'an unrelated reply' });
    sql('UPDATE messages SET served_by_turn = 1 WHERE id = ?', other.id);
    expect(dueOf(MAIN).now).toBe(true);
  });
});

describe('a promise with a time brings the agent back to decide again', () => {
  interface DueEvent { seq: number; served: number | null; content: string; root_kind: string | null; root_id: string | null }
  /** Every event written for this promise, oldest first: served, expired or stranded, all of them. */
  const dueEvents = (taskId: string): DueEvent[] => getDb().prepare(
    `SELECT seq, served_by_turn AS served, content, root_kind, root_id FROM messages
      WHERE origin_intent = 'promise_due' AND task_id = ? ORDER BY seq ASC`).all(taskId) as DueEvent[];
  const servedOf = (seq: number): number | null =>
    (getDb().prepare('SELECT served_by_turn AS served FROM messages WHERE seq = ?').get(seq) as { served: number | null }).served;
  /** The wake that takes nothing up: its turn starts and ends with the event still unserved. */
  const quietWake = (): void => { wake.mockImplementation(async () => 'ran'); };
  /** The wake that takes up the oldest event still unserved, as one engine turn does. */
  const serveOneWake = (): void => {
    wake.mockImplementation(async (id: string) => {
      sql(`UPDATE messages SET served_by_turn = 1 WHERE seq = (SELECT seq FROM messages
            WHERE agent_id = ? AND lane = 'events' AND served_by_turn IS NULL ORDER BY seq LIMIT 1)`, id);
      return 'ran';
    });
  };
  /** The owner's Stop between two turns, as this bed writes it. */
  const stopRow = (turnNumber: number): void => {
    sql("INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered) VALUES (?, ?, datetime('now'), datetime('now'), 'stop', 0)", MAIN, turnNumber);
  };
  /** Every ask closed, so the promise is all that is owed: an open ask is a person owed now, and a promise never comes
   *  behind one. The rank does not read the ask's state, so closing it keeps the root it grew out of. */
  const abandonAsks = (): void => { sql("UPDATE work SET state = 'abandoned', closed_at = ? WHERE agent_id = ? AND kind = 'ask'", Date.now(), MAIN); };
  /** One fire, one wake: the timer the last fire left standing is cleared first, so a step is never two fires. Clearing
   *  the timers also puts the fake clock back at the moment `useFakeTimers` caught it, so the time this case jumped to
   *  is pinned back around the clear. */
  const oneFire = async (): Promise<void> => {
    const at = Date.now();
    vi.clearAllTimers();
    vi.setSystemTime(at);
    armOwedClock();
    await vi.advanceTimersByTimeAsync(1_500);   // a second to fire, the stagger to wake
  };
  /** Fire one at a time until the promise has `want` events; never two events in one step. */
  const firesUntil = async (taskId: string, want: number): Promise<void> => {
    for (let n = 0; n < 8 && dueEvents(taskId).length < want; n++) await oneFire();
    if (dueEvents(taskId).length < want) throw new Error(`the promise wrote ${dueEvents(taskId).length} events, not ${want}`);
  };
  /** The past, with the Dojo down: the timer of a process that is gone cannot fire, so only the clock moves. */
  const jumpTo = (ms: number): void => { vi.clearAllTimers(); vi.setSystemTime(ms); armOwedClock(); };
  /** The owner's Stop between two turns, at a moment the case names on SQLite's own clock. This bed's events are
   *  written from that same clock, so two seconds back puts the Stop before every event a step writes after it. */
  const stopAt = (turnNumber: number, ago = '-2 seconds'): void => {
    sql("INSERT INTO turns (agent_id, turn_number, started_at, ended_at, exit_reason, answered) VALUES (?, ?, datetime('now', ?), datetime('now', ?), 'stop', 0)", MAIN, turnNumber, ago, ago);
  };
  /** The wake that takes the oldest event still unserved up as its own turn and leaves that turn unfinished: the
   *  claim lives with the turn, so the event is owed again only once the turn has ended. */
  const claimingWake = (): void => {
    let turn = 5;
    wake.mockImplementation(async (id: string) => {
      const n = turn;
      turn += 1;
      sql("INSERT INTO turns (agent_id, turn_number, started_at, answered) VALUES (?, ?, datetime('now'), 0)", MAIN, n);
      const ev = getDb().prepare(`SELECT seq FROM messages WHERE agent_id = ? AND lane = 'events' AND served_by_turn IS NULL
        ORDER BY seq LIMIT 1`).get(id) as { seq: number } | undefined;
      if (ev) claimEngineEventByRowid({ rowid: ev.seq, agentId: id, turnNumber: n });
      return 'ran';
    });
  };
  /** `count` promises due at this very minute, each under its own title: one title cannot carry them. */
  const promisesDueNow = (count: number): string[] => {
    const due = Date.now();
    const ids: string[] = [];
    for (let n = 1; n <= count; n++) {
      const id = `cmt:many${n}`;
      sql(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes,
          closes_thread, title, opened_at, updated_at, next_attempt_at, closed_at)
        VALUES (?, 'commitment', ?, 'owner', 'none', 'none', 'open', 'promise', 0, 0, ?, ?, ?, ?, NULL)`,
        id, MAIN, `check back on lot ${n}`, due, due, due);
      ids.push(id);
    }
    return ids;
  };
  const sweptOf = (seq: number): number | null =>
    (getDb().prepare('SELECT swept_at FROM messages WHERE seq = ?').get(seq) as { swept_at: number | null }).swept_at;

  it('comes back at its own time, once, and keeps that time while its turn is unfinished', async () => {
    const at = Date.now() + 2 * 86_400_000;
    await openedWith(local(at));
    const id = row()!.id;

    await vi.advanceTimersByTimeAsync(47 * 3_600_000);
    expect(dueEvents(id)).toHaveLength(0);
    expect(wake).not.toHaveBeenCalled();       // the clock slept past it: a promise not due yet wakes nobody

    await vi.advanceTimersByTimeAsync(3_600_000 + 120_000);
    expect(dueEvents(id)).toHaveLength(1);
    expect(wake).toHaveBeenCalledWith(MAIN, '');

    await vi.advanceTimersByTimeAsync(60_000);
    expect(dueEvents(id)).toHaveLength(1);         // its event is on its way: no second one for the same time
    expect(row()?.due).toBe(at - (at % 60_000));   // the time stands until its turn finishes
  });

  it('ranks its due event with the request it grew out of', async () => {
    // The rank is read while the event is still on its way: a wake that took it up leaves the reader nothing to rank,
    // so the wake writes the rank down before it serves, as a turn that is about to serve still could.
    const ranks: Array<number | undefined> = [];
    wake.mockImplementation(async (id: string) => {
      ranks.push(nextOwed(id).find((i) => i.kind === 'clock')?.rank);
      sql(`UPDATE messages SET served_by_turn = 1 WHERE seq = (SELECT seq FROM messages
            WHERE agent_id = ? AND lane = 'events' AND served_by_turn IS NULL ORDER BY seq LIMIT 1)`, id);
      return 'ran';
    });

    const her = askOf('contact', CONTACT_ASK);
    const hers = await promiseMadeIn(1, 'send her the quote', { kind: 'ask', ...her }, local(Date.now() + 60_000));
    abandonAsks();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(dueEvents(hers)).toHaveLength(1);
    expect(dueEvents(hers)[0]).toMatchObject({ root_kind: 'ask', root_id: her.id });
    expect(ranks).toEqual([4]);                     // a known person's request, however they reach the agent

    const him = askOf('owner', OWNER_ASK);
    const his = await promiseMadeIn(2, 'file the permit', { kind: 'ask', ...him }, local(Date.now() + 60_000));
    abandonAsks();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(dueEvents(his)).toHaveLength(1);
    expect(ranks[1]).toBe(3);                       // the owner's request outranks it

    const plain = await promiseMadeIn(3, 'oil the hinge', null, local(Date.now() + 60_000));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(dueEvents(plain)).toHaveLength(1);
    expect(dueEvents(plain)[0]).toMatchObject({ root_kind: null, root_id: null });
    expect(ranks[2]).toBe(6);                       // a promise of its own ranks on its own
  });

  it('a Dojo that was down through its time comes back once, not once for every missed hour', async () => {
    const T = Date.now();
    const when = local(T + 3_600_000);
    await openedWith(when);
    const id = row()!.id;

    jumpTo(T + 4 * 3_600_000);
    await vi.advanceTimersByTimeAsync(30_000);
    const events = dueEvents(id);
    expect(events).toHaveLength(1);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(events[0].content).toContain(`[SOURCE: PROMISE DUE] ${PROMISE}`);
    expect(events[0].content).toContain(`due ${renderInstant(tsToMs(when))}`);   // the time the promise named
    expect(events[0].content).not.toContain(renderInstant(T + 4 * 3_600_000));   // never the time it fired at
  });

  it('never comes back behind something else the agent owes', async () => {
    serveOneWake();
    const other = insertEngineEventIfAbsent({
      agentId: MAIN, content: '[SOURCE: SCHEDULER] water the plants', originIntent: 'scheduler',
      work: { taskId: null, runId: null, rootKind: null, rootId: null },
    })!;
    await openedWith(local(Date.now()));
    const id = row()!.id;

    await vi.advanceTimersByTimeAsync(1_500);      // this wake takes the other event up; the promise waits
    expect(servedOf(other.seq)).not.toBeNull();
    expect(dueEvents(id)).toHaveLength(0);

    stopRow(100);                                  // the owner's Stop between the two turns
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    const events = dueEvents(id);
    expect(events).toHaveLength(1);
    expect(events[0].served).not.toBeNull();       // and with nothing else owed the wake takes it up
  });

  it('writes at most three events for one time, then lets the time go and keeps the promise', async () => {
    quietWake();
    await openedWith(local(Date.now() + 60_000));
    const id = row()!.id;
    jumpTo(row()!.due! + 5_000);

    for (let n = 1; n <= 3; n++) {
      await firesUntil(id, n);
      const seq = dueEvents(id)[n - 1].seq;
      for (let k = 0; k < 5; k++) recordEngineEventDeliveryFailure(MAIN, seq);   // the fifth expires the event
    }

    const wakes = wake.mock.calls.length;
    armOwedClock();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(dueEvents(id)).toHaveLength(3);
    expect(row()).toMatchObject({ state: 'open', due: null });   // the time goes; the promise stays in the open work
    expect(wake).toHaveBeenCalledTimes(wakes);                   // a promise with no time owed wakes nobody
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dueEvents(id)).toHaveLength(3);                       // and no fourth event for that time
  });

  it('does not charge the three to events a Stop stranded', async () => {
    quietWake();
    await openedWith(local(Date.now() + 60_000));
    const id = row()!.id;
    jumpTo(row()!.due! + 5_000);

    for (const turn of [100, 101, 102]) {
      await firesUntil(id, turn - 99);
      sql('UPDATE messages SET created_at = created_at - 10000 WHERE seq = ?', dueEvents(id)[turn - 100].seq);
      stopRow(turn);   // its event never reached a turn: the promise is owed again, and charged none of its three
    }

    wake.mockImplementation(async (woken: string) => {
      sql("UPDATE messages SET served_by_turn = 1 WHERE agent_id = ? AND lane = 'events' AND served_by_turn IS NULL", woken);
      return 'ran';
    });
    armOwedClock();
    await vi.advanceTimersByTimeAsync(2_000);
    const events = dueEvents(id);
    expect(events).toHaveLength(4);                    // the three stranded ones cost the promise nothing
    expect(events[3].served).not.toBeNull();
    expect(row()?.due).not.toBeNull();                 // the time stands: the promise keeps its three tries
  });

  it("with the owner's switch turned off before its time, the time is let go and no turn comes", async () => {
    await openedWith(local(Date.now() + 60_000));
    const id = row()!.id;
    sql("DELETE FROM config WHERE key = 'initiative'");   // the owner turns his switch off before the time comes

    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(dueEvents(id)).toHaveLength(0);
    expect(wake).not.toHaveBeenCalled();
    expect(row()).toMatchObject({ state: 'open', due: null });   // switching on later replays nothing
  });

  it('a closed promise never fires (guard)', async () => {
    await openedWith(local(Date.now() + 60_000));
    const id = row()!.id;
    dismissCommitment(id, { agentId: MAIN, reason: 'no longer needed' });

    armOwedClock();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(dueEvents(id)).toHaveLength(0);
    expect(wake).not.toHaveBeenCalled();
  });

  it('never ahead of a person', async () => {
    quietWake();
    const her = askOf('contact', CONTACT_ASK);
    const hers = await promiseMadeIn(1, 'send her the quote', { kind: 'ask', ...her }, local(Date.now()));

    await oneFire();
    expect(dueEvents(hers)).toHaveLength(0);          // her request is owed now: the promise waits behind it

    abandonAsks();
    await oneFire();
    const events = dueEvents(hers);
    expect(events).toHaveLength(1);
    expect(events[0].root_kind).toBe('ask');
    expect(nextOwed(MAIN).find((i) => i.kind === 'clock')?.rank).toBe(4);
  });

  it("the owner's Stop of another turn, before the time", async () => {
    quietWake();
    await openedWith(local(Date.now() + 60_000));
    const id = row()!.id;

    const stopped = stoppedRequestsOf(MAIN);
    expect(stopped.jobs).not.toContain(id);           // a Stop of another turn takes up nothing of this promise
    expect(stopped.asks).not.toContain(id);

    stopAt(100, '-1 hour');                            // the owner stopped another turn, an hour before this time
    jumpTo(row()!.due! + 5_000);                       // the time comes with that Stop long behind it
    await oneFire();
    const events = dueEvents(id);
    expect(events).toHaveLength(1);
    expect(getPendingEngineEvent(MAIN)?.rowid).toBe(events[0].seq);   // the Stop is an hour old: the event is on its way
  });

  it("the owner's Stop while the agent is busy", async () => {
    quietWake();
    await openedWith(local(Date.now() + 60_000));
    const id = row()!.id;

    activeRuns.add(MAIN);
    jumpTo(row()!.due! + 5_000);                       // the time comes while the agent is mid another run
    await oneFire();
    expect(dueEvents(id)).toHaveLength(0);            // the clock passes a busy agent by and wakes nothing
    expect(wake).not.toHaveBeenCalled();

    stopAt(100);                                       // the owner stopped that run
    activeRuns.delete(MAIN);
    await oneFire();
    const events = dueEvents(id);
    expect(events).toHaveLength(1);
    expect(getPendingEngineEvent(MAIN)?.rowid).toBe(events[0].seq);
  });

  it("a restart during the promise's own turn", async () => {
    claimingWake();
    await openedWith(local(Date.now()));
    const id = row()!.id;

    await oneFire();
    expect(dueEvents(id)).toHaveLength(1);
    expect(servedOf(dueEvents(id)[0].seq)).toBe(5);   // the turn that took it up has not ended

    await oneFire();
    expect(dueEvents(id)).toHaveLength(1);            // that turn is still open: the event is still live

    // The Dojo goes down with that turn open and comes back a minute later. Clearing the timers leaves the fake
    // clock at the moment this case caught it, so the minute it spent down is pinned forward by hand: a due event
    // carries the fire's millisecond as its own, so a restart reading that same millisecond writes nothing new.
    const down = Date.now();
    vi.clearAllTimers();                              // the Dojo goes down mid turn
    markTurnsTerminated(MAIN);                        // what its start-up does to turns left open
    serveOneWake();                                   // and the wake of the turn that comes up takes the event up
    jumpTo(down + 60_000);

    await oneFire();
    const events = dueEvents(id);
    expect(events).toHaveLength(2);                   // one fresh event for the same time, the old one kept
    expect(events[1].served).not.toBeNull();          // and the fresh one is taken up

    await oneFire();
    expect(dueEvents(id)).toHaveLength(2);            // it fires again once, not again every minute
  });

  it('a due turn that ended without clearing the time (a throw, a budget stop)', async () => {
    claimingWake();
    await openedWith(local(Date.now()));
    const id = row()!.id;

    await oneFire();
    expect(dueEvents(id)).toHaveLength(1);
    expect(servedOf(dueEvents(id)[0].seq)).toBe(5);

    sql("UPDATE turns SET ended_at = datetime('now'), exit_reason = 'unknown' WHERE agent_id = ? AND turn_number = 5", MAIN);
    await oneFire();
    expect(dueEvents(id)).toHaveLength(2);            // its turn is over: the event no longer holds the promise
  });

  it('a person arrives between the write and the turn, then the owner Stops her turn', async () => {
    quietWake();
    await openedWith(local(Date.now()));
    const id = row()!.id;

    await oneFire();
    expect(dueEvents(id)).toHaveLength(1);
    expect(dueEvents(id)[0].served).toBeNull();       // the wake came and went: nobody took the event up

    sql('UPDATE messages SET created_at = created_at - 10000 WHERE seq = ?', dueEvents(id)[0].seq);
    askOf('contact', CONTACT_ASK);                    // storing it opens her request
    stopAt(100, '-5 seconds');                        // her turn stopped: the moment its event was written is behind
    abandonAsks();

    await oneFire();
    const events = dueEvents(id);
    expect(events).toHaveLength(2);
    expect(getPendingEngineEvent(MAIN)?.rowid).toBe(events[1].seq);   // the stranded one is handed out no more
  });

  it('the event expires after failed deliveries', async () => {
    quietWake();
    await openedWith(local(Date.now()));
    const id = row()!.id;

    await oneFire();
    expect(dueEvents(id)).toHaveLength(1);
    const first = dueEvents(id)[0].seq;
    for (let k = 0; k < 5; k++) recordEngineEventDeliveryFailure(MAIN, first);   // the fifth expires the event
    expect(sweptOf(first)).not.toBeNull();

    await oneFire();
    expect(dueEvents(id)).toHaveLength(2);
    expect(row()!.due).not.toBeNull();                // the time stands: one of the three is spent, not all three
  });

  it('an event past its six hours while the agent is parked', async () => {
    quietWake();
    await openedWith(local(Date.now()));
    const id = row()!.id;

    await oneFire();
    expect(dueEvents(id)).toHaveLength(1);

    sql('UPDATE messages SET created_at = created_at - 7 * 3_600_000 WHERE seq = ?', dueEvents(id)[0].seq);
    await oneFire();
    expect(dueEvents(id)).toHaveLength(2);            // an event seven hours old holds a promise open no longer
  });

  it('25 promises due in the same minute', async () => {
    serveOneWake();
    const ids = promisesDueNow(25);

    armOwedClock();
    await vi.advanceTimersByTimeAsync(2 * 60_000);

    for (const id of ids) {
      const events = dueEvents(id);
      expect(events).toHaveLength(1);                 // one event each: a wake writes one, the rest wait for later
      expect(events[0].served).not.toBeNull();        // and it was taken up, so the next wake takes the next one
    }
    expect(wake).toHaveBeenCalledTimes(25);            // one wake each, under the storm guard's thirty
  });

  /** A live call registered with a no-op `send`: its own words go nowhere, only its liveness is real here. */
  const liveCall = (): CallSession => {
    const session = new CallSession({
      callSid: 'CA901', streamSid: 'MZ9', direction: 'inbound',
      fromNumber: CONTACT, toNumber: '+15550002222', send: () => {},
    });
    registerCallSession(session);
    openCallSid = 'CA901';
    return session;
  };

  it('waits while a call is live, and comes due once when the call ends', async () => {
    const session = liveCall();
    await openedWith(local(Date.now() - 60_000));   // its time was already past when it was recorded
    const id = row()!.id;

    await vi.advanceTimersByTimeAsync(5_000);
    expect(dueEvents(id)).toHaveLength(0);           // a promise waits while a call is live
    expect(wake).not.toHaveBeenCalled();

    session.end('stop');
    await vi.advanceTimersByTimeAsync(2_000);
    const events = dueEvents(id);                    // the call's end armed the clock: one event, taken up
    expect(events).toHaveLength(1);
    expect(events[0].served).not.toBeNull();
  });

  it('with no call registered the same promise is due within 2 seconds (guard)', async () => {
    await openedWith(local(Date.now() - 60_000));
    const id = row()!.id;

    await vi.advanceTimersByTimeAsync(2_000);
    const events = dueEvents(id);
    expect(events).toHaveLength(1);
    expect(events[0].served).not.toBeNull();
  });
});
