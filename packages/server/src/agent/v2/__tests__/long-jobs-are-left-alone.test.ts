// ════════════════════════════════════════════════════════════════════════════════
// t137 (v3.3.3) — LONG JOBS ARE LEFT ALONE TO FINISH. Tracker #9, #10 and the t125 regression.
//
// The owner's ruling (OR-LONG-JOBS): agents work long jobs for as long as they need; the
// Dojo must not "panic every 15 minutes because an agent isn't responding". This file
// drives the ENGINE'S REAL TURN ENTRY (`runV2Turn`) across real 15-minute checkpoints, on
// the real migration chain, with a scripted provider, and reads the RECORDS the platform
// keeps — message rows, chat broadcasts, the turn record, the work row, the task log —
// never the model's prose.
//
// The three witnesses, each RED at v3.3.2 (`00a2b34d`) before the fix:
//   (a) t125: a continuation turn that ends empty after tools was counted as "owing a
//       person" (`ctx.triggerRow !== null`, while the preflight hands `undefined` when
//       nobody waits), so it got a silent retry, an empty-reply steer, and a floor-ghost
//       "your agent returned an empty reply" row in the owner's chat.
//   (b) a parked continuation on a read-only claimed task was moved to "paused, waiting
//       on the owner" by the engine while the engine itself had just queued its
//       continuation — the pause the project manager then rejected as vague.
//   (c) every park wrote an owner-visible "[System: This turn ran for N minutes. Pausing
//       here … (k of 3)]" row and broadcast it to the chat.
// ════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { ToolCall } from '@dojo/shared';

// The mocks: helpers/spied-turn.ts. This file records deliveries, has no budget and simulates the model wholly.
vi.mock('../../../db/connection.js', async () => (await import('./helpers/spied-turn.js')).connectionMock());
vi.mock('../../../gateway/ws.js', async (orig) => (await import('./helpers/spied-turn.js')).recordingSocketMock(await orig()));
vi.mock('../../model.js', async (orig) => (await import('./helpers/spied-turn.js')).modelMock(await orig(), 200000));
vi.mock('../../tools/index.js', async (orig) => (await import('./helpers/spied-turn.js')).toolsMock(await orig()));
vi.mock('../steps/call-llm/vision-gate.js', async () => (await import('./helpers/spied-turn.js')).visionGateMock());
vi.mock('../../runtime.js', async () => (await import('./helpers/spied-turn.js')).runtimeMock());
vi.mock('../../pending-attachments.js', async () => (await import('./helpers/spied-turn.js')).pendingAttachmentsMock());
vi.mock('../../../costs/tracker.js', async () => (await import('./helpers/spied-turn.js')).unbudgetedTrackerMock());
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/spied-turn.js')).embeddingsMock());
vi.mock('../../../services/imessage-bridge.js', async () => (await import('./helpers/spied-turn.js')).imessageMock());
vi.mock('../../../memory/compaction.js', async (orig) => (await import('./helpers/spied-turn.js')).compactionMock(await orig()));
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/spied-turn.js')).assemblerMock());
vi.mock('../../../config/platform.js', async () => (await import('./helpers/spied-turn.js')).platformMock());
vi.mock('../../spawner.js', async () => (await import('./helpers/spied-turn.js')).spawnerMock());
vi.mock('../../errors.js', async (orig) => (await import('./helpers/spied-turn.js')).errorsMock(await orig()));
vi.mock('../../../healer/injury-recovery.js', async () => (await import('./helpers/spied-turn.js')).injuryMock());
vi.mock('../../../vault/maintenance.js', async () => (await import('./helpers/spied-turn.js')).maintenanceMock());
vi.mock('../../../services/capabilities.js', async () => (await import('./helpers/spied-turn.js')).capabilitiesMock());
vi.mock('../../../services/presence.js', async () => (await import('./helpers/spied-turn.js')).presenceMock());
vi.mock('../../../router/scorer.js', async () => (await import('./helpers/spied-turn.js')).scorerMock());
vi.mock('../../../router/selector.js', async () => (await import('./helpers/spied-turn.js')).selectorMock());
vi.mock('../../../logger.js', async () => (await import('./helpers/spied-turn.js')).loggerMock());
vi.mock('../../../tracker/task-stamps.js', async (orig) => (await import('./helpers/spied-turn.js')).taskStampsMock(await orig()));
vi.mock('../answered-edge.js', async (orig) => (await import('./helpers/spied-turn.js')).answeredEdgeMock(await orig()));
vi.mock('../steer-queue.js', async (orig) => (await import('./helpers/spied-turn.js')).steerQueueMock(await orig()));

import {
  mockDb, broadcastSpy, callModelSpy, executeToolSpy, handleMessageSpy, onAgentInjuredSpy,
  isContextOverflowErrorMock, removeCapabilitySpy, recordErrorMock, drainPendingAttachmentsSpy, recordCostSpy,
  queueEmbeddingSpy, sendIMessageSpy, checkAndCompactSpy, loggerWarnSpy, loggerErrorSpy, stampTasksSpy,
  terminalDeliveryForTurnSpy, pauseDriveWorkWaitingOnOwnerSpy, enqueueSteerSpy, migratedDb,
} from './helpers/spied-turn.js';

/** A park dates the job's task row: that due is the continuation. */
const jobParked = (): boolean => !!mockDb.current!.prepare("SELECT 1 FROM work WHERE agent_id = 'primary' AND kind = 'task' AND next_attempt_at IS NOT NULL").get();

import { runV2Turn } from '../loop.js';
import {
  stoppedAgents, recoveryRunStreak, pendingWakeups,
  doomedPrefillCompactionSpent, declaredPatienceHonestFailTurn,
} from '../../shared-state.js';
import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { transition } from '../../../work/store.js';

/** The owner's world: one provider, one model, one agent, the owner's dashboard
 *  conversation and the owner's ask — through the real message writer, which opens the ask. */
function setupTestDb(): Database.Database {
  const db = migratedDb(runMigrations);
  mockDb.current = db;
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('test-provider', 'Test', 'anthropic', 'api_key')`).run();
  db.prepare(
    `INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
     VALUES ('test-model', 'test-provider', 'Test Model', 'test-1', '["tools","vision"]', 200000, 1)`,
  ).run();
  db.prepare(
    `INSERT INTO agents (id, name, model_id, status, config, classification)
     VALUES ('primary', 'Primary', 'test-model', 'idle', '{}', 'sensei')`,
  ).run();
  db.prepare(
    `INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at)
     VALUES ('conv-primary', 'primary', 'dashboard', NULL, 'owner', datetime('now'))`,
  ).run();
  insertMessage({
    id: 'msg-user-1', agentId: 'primary', role: 'user',
    content: 'Read every file in the research folder and write me a summary of what they say.',
    turnNumber: 1, channel: 'dashboard', senderId: 'owner', conversationId: 'conv-primary',
    inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }),
  });
  return db;
}

beforeEach(() => {
  mockDb.current = setupTestDb();
  for (const s of [broadcastSpy, callModelSpy, executeToolSpy, handleMessageSpy,
    onAgentInjuredSpy, recordCostSpy, queueEmbeddingSpy, sendIMessageSpy, checkAndCompactSpy,
    enqueueSteerSpy, stampTasksSpy, terminalDeliveryForTurnSpy, pauseDriveWorkWaitingOnOwnerSpy,
    loggerWarnSpy, loggerErrorSpy, removeCapabilitySpy, drainPendingAttachmentsSpy]) {
    s.mockClear();
  }
  callModelSpy.mockReset();
  executeToolSpy.mockReset();
  isContextOverflowErrorMock.mockImplementation(() => false);
  recordErrorMock.mockImplementation(() => false);
  stoppedAgents.clear();
  recoveryRunStreak.clear();
  doomedPrefillCompactionSpent.clear();
  declaredPatienceHonestFailTurn.clear();
  pendingWakeups.clear();
});

afterEach(() => {
  mockDb.current?.close();
  mockDb.current = null;
});

// ── The long job, through the real turn entry ──────────────────────────────────────

const TURN_BUDGET_MS = 15 * 60 * 1000;

/** The engine's clock, moved forward without fake timers (the loop's own timers must keep
 *  running). `turnStartMs` is read through `Date.now`, so an offset applied mid-turn reads
 *  as "this turn has been running that long" and an offset carried into the next turn is
 *  simply later wall-clock. */
function controllableClock(): { jump: (ms: number) => void; restore: () => void } {
  const real = Date.now.bind(Date);
  let offset = 0;
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + offset);
  return { jump: (ms: number) => { offset += ms; }, restore: () => spy.mockRestore() };
}

let toolSeq = 0;

/** One READ-ONLY round (a `file_read`, never an effectful call) that crosses the 15-minute
 *  checkpoint, then whatever the model says next. `narrate` is the working line a model
 *  sends beside its tool call ("still reading…"); `thenSays` is its next reply. The clock
 *  jump lives inside the tool call — the checkpoint is read once per loop head, so the
 *  budget can only be crossed between rounds — and is undone when the turn ends, because
 *  the turn's start is read through `new Date()` and an offset left running would make
 *  the NEXT turn look fifteen minutes old before it had called the model once. */
async function readOnlyTurnAcrossTheCheckpoint(
  opts: { narrate?: string; thenSays?: string; extraMs?: number } = {},
): Promise<void> {
  let call = 0;
  callModelSpy.mockImplementation(async () => {
    call++;
    if (call === 1) {
      toolSeq++;
      return {
        content: opts.narrate ?? '',
        toolCalls: [{ id: `tc-read-${toolSeq}`, name: 'file_read', arguments: { path: `/research/part-${toolSeq}.txt` } }],
        inputTokens: 100, outputTokens: 5, stopReason: 'tool_use',
      };
    }
    return { content: opts.thenSays ?? '', toolCalls: [], inputTokens: 100, outputTokens: 5, stopReason: 'end_turn' };
  });
  const clock = controllableClock();
  executeToolSpy.mockImplementation(async (_agentId: string, toolCall: ToolCall) => {
    clock.jump(TURN_BUDGET_MS + 60_000 + (opts.extraMs ?? 0));
    // The read finds nothing, so the job does not move and the window's end is a checkpoint.
    return { toolCallId: toolCall.id, name: toolCall.name, content: 'no such file', isError: true };
  });
  try {
    await runV2Turn('primary');
  } finally {
    clock.restore();
  }
}

/**
 * t139 round 3 (R-V333-8) — the park no longer closes the owner's ask on the narration it held
 * back: that line is the job's opening, not its answer, so the ask stays OWED for the
 * continuation. These clauses are about the OTHER shape — a continuation with NOBODY waiting —
 * which used to be produced by exactly that close. The owner now withdraws the request through
 * the spine's own door, which is the honest way to have nobody waiting.
 */
function ownerWithdrawsTheAsk(): void {
  const ask = mockDb.current!.prepare(`SELECT id, state FROM work WHERE kind = 'ask'`).get() as { id: string; state: string };
  expect(ask.state).toBe('blocked');   // still owed after the park, held on its job
  const r = transition(ask.id, { to: 'abandoned', by: 'owner', actorId: 'owner', expectedState: 'blocked', reason: 'the owner withdrew it' });
  expect(r.kind).toBe('applied');
}

/** The park dated the job's task on the test's jumped clock; on real time it is due now. */
const dueNow = (): void => { mockDb.current!.prepare('UPDATE work SET next_attempt_at = ? WHERE next_attempt_at IS NOT NULL').run(Date.now()); };

/** The task the agent claimed for this job, in the drive state, touched just now. */
function seedInFlightTask(id = 'w-long-job'): void {
  const now = Date.now();
  // t139 round 2: the task is LINKED to the owner's ask that started it (`msg-user-1`), the shape
  // every model- and floor-opened task has. The engine's waiting-on-owner pause now considers
  // only work linked to the request the turn answered, so an unlinked fixture no longer reaches it.
  mockDb.current!.prepare(
    `INSERT INTO work (id, agent_id, kind, requester, root_kind, root_id, state, intent,
                       wakes, closes_thread, title, opened_at, updated_at, source_message_id)
     VALUES (?, 'primary', 'task', 'owner', 'tracker', ?, 'claimed', 'action', 1, 0,
             'summarise the research folder', ?, ?, 'msg-user-1')`,
  ).run(id, id, now, now);
}

/** The row's state, or its hold when it is held (a pause is a hold on Working work). */
const workState = (id: string): string =>
  (mockDb.current!.prepare('SELECT COALESCE(hold_kind, state) AS state FROM work WHERE id = ?').get(id) as { state: string }).state;

const turnRows = (): Array<{ turn_number: number; exit_reason: string | null; answered: number; effectful_calls: number }> =>
  mockDb.current!.prepare(
    `SELECT turn_number, exit_reason, answered, effectful_calls FROM turns WHERE agent_id = 'primary' ORDER BY turn_number`,
  ).all() as Array<{ turn_number: number; exit_reason: string | null; answered: number; effectful_calls: number }>;

const messageRows = (): Array<{ role: string; content: string; turn_number: number | null }> =>
  mockDb.current!.prepare(
    `SELECT role, content, turn_number FROM messages WHERE agent_id = 'primary' ORDER BY rowid`,
  ).all() as Array<{ role: string; content: string; turn_number: number | null }>;

const chatBroadcasts = (): Array<{ role?: string; content?: string }> =>
  broadcastSpy.mock.calls
    .map((c) => c[0] as { type?: string; message?: { role?: string; content?: string } })
    .filter((e) => e.type === 'chat:message')
    .map((e) => e.message ?? {});

const systemRowsOfTurn = (turn: number): string[] =>
  messageRows().filter((m) => m.role === 'system' && m.turn_number === turn).map((m) => m.content);

const taskLogFor = (id: string): Array<{ entry_kind: string; to_status: string | null; from_entity: string }> =>
  mockDb.current!.prepare(
    `SELECT kind AS entry_kind, json_extract(payload, '$.to') AS to_status, actor AS from_entity
       FROM work_events WHERE work_id = ? ORDER BY id`,
  ).all(id) as Array<{ entry_kind: string; to_status: string | null; from_entity: string }>;

const emptyReplySteers = (): number =>
  enqueueSteerSpy.mock.calls.filter((c) => (c[1] as { floor?: string }).floor === 'empty-response').length;

/** A turn that does one read-only tool call and then returns NOTHING — no text, no tools. */
async function readsThenSaysNothing(): Promise<number> {
  let call = 0;
  callModelSpy.mockImplementation(async () => {
    call++;
    if (call === 1) {
      return {
        content: '', toolCalls: [{ id: `tc-quiet-${++toolSeq}`, name: 'file_read', arguments: { path: '/research/index.txt' } }],
        inputTokens: 100, outputTokens: 5, stopReason: 'tool_use',
      };
    }
    return { content: '', toolCalls: [], inputTokens: 100, outputTokens: 5, stopReason: 'end_turn' };
  });
  executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) => (
    { toolCallId: tc.id, name: tc.name, content: 'file body', isError: false }));
  await runV2Turn('primary');
  return call;
}

// ════════════════════════════════════════════════════════════════════════════════
// (c) THE PARK IS HOUSEKEEPING. It still checkpoints, still asks the token math about a
// compaction, still squares the tracker and still queues the continuation — the owner
// simply no longer gets a line in the chat every fifteen minutes about it.
// ════════════════════════════════════════════════════════════════════════════════
describe('t137 (c): a 15-minute park writes nothing to the owner\'s chat', () => {
  it('the park happens (exit `iteration_cap`, continuation queued), and it leaves ZERO system rows and ZERO chat broadcasts', async () => {
    seedInFlightTask();
    await readOnlyTurnAcrossTheCheckpoint();

    // Positive control: the turn genuinely parked. A fix that stopped parking is not a fix.
    expect(turnRows()).toEqual([expect.objectContaining({ turn_number: 1, exit_reason: 'iteration_cap' })]);
    expect(jobParked()).toBe(true);
    expect(checkAndCompactSpy).not.toHaveBeenCalled();

    // The record, counted: the turn's rows are the job's own rows and nothing else.
    expect(systemRowsOfTurn(1)).toEqual([]);
    expect(messageRows().filter((m) => m.turn_number === 1).map((m) => m.role)).toEqual(['user', 'assistant', 'tool']);
    expect(chatBroadcasts().filter((m) => m.role === 'system')).toEqual([]);
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// (b) THE ENGINE NEVER PAUSES WORK ITS OWN TURN IS STILL DOING. A turn that parked queued
// its own continuation: the ball is with the agent, not the owner. The project manager's
// "vague pause" reject (#9) had nothing to judge but this engine-made pause.
// ════════════════════════════════════════════════════════════════════════════════
describe('t137 (b): a parked turn never moves its task to "paused, waiting on the owner"', () => {
  it('two parks of a read-only job that spoke to the owner: the task stays claimed, the PM has nothing to reject', async () => {
    seedInFlightTask();
    // The owner's ask turn: a working line beside the first read, then the 15-minute park.
    await readOnlyTurnAcrossTheCheckpoint({ narrate: 'Starting on the research folder now.' });
    expect(workState('w-long-job')).toBe('claimed');
    pendingWakeups.clear();

    // The continuation: same shape again.
    await readOnlyTurnAcrossTheCheckpoint({ narrate: 'Still reading the second half of the folder.' });
    expect(workState('w-long-job')).toBe('claimed');

    // Positive controls: both turns parked and neither performed an effectful call.
    // t139 round 4 (R-V333-11): the parked turns are NOT `answered` any more — the finalize
    // recovery used to deliver the held-back working line as the turn's answer bubble at the park
    // (the owner's "filler line every 15 minutes", #10), and a continuing turn no longer does. So
    // the old pause's `answered` condition no longer holds here at all; the queued-continuation
    // refusal stays as the guard for a continuing turn that DID answer (a live-ask answer
    // delivered mid-turn). Was: `t.answered === 1`.
    const turns = turnRows();
    expect(turns.filter((t) => t.exit_reason === 'iteration_cap')).toHaveLength(2);
    expect(turns.every((t) => t.answered === 0 && t.effectful_calls === 0)).toBe(true);
    expect(pauseDriveWorkWaitingOnOwnerSpy).toHaveBeenCalledTimes(2);

    // Nothing for the PM to judge, nothing rejected, nothing reverted, no stalemate.
    expect(mockDb.current!.prepare("SELECT hold_kind FROM work WHERE id = 'w-long-job'").get(), 'nothing holds the task').toEqual({ hold_kind: null });
    const log = taskLogFor('w-long-job');
    expect(log.filter((e) => e.to_status === 'paused')).toEqual([]);
    expect(mockDb.current!.prepare(
      `SELECT COUNT(*) AS n FROM adjudications WHERE work_id = 'w-long-job'`,
    ).get()).toEqual({ n: 0 });
  });

  it('the OTHER engine continuation (the 75-call tool-loop checkpoint) is not a hand-back either', async () => {
    // The turn spoke, tried 75 files that were not there, and the window's end parked it.
    // The queued-continuation arm is what keeps this claimed.
    seedInFlightTask();
    mockDb.current!.prepare('UPDATE work SET updated_at = ? WHERE id = ?').run(Date.now() + 5_000, 'w-long-job');
    let call = 0;
    callModelSpy.mockImplementation(async () => {
      call++;
      return {
        content: call === 1 ? 'Starting on the research folder now.' : '',
        toolCalls: [{ id: `tc-loop-${call}`, name: 'file_read', arguments: { path: `/research/file-${call}.txt` } }],
        inputTokens: 100, outputTokens: 5, stopReason: 'tool_use',
      };
    });
    executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) => (
      { toolCallId: tc.id, name: tc.name, content: 'no such file', isError: true }));
    await runV2Turn('primary');

    const [t] = turnRows();
    // t139 round 4 (R-V333-11): the held-back working line is not delivered as the answer of a
    // turn the engine is continuing. Was: `toBe(1)`.
    expect(t.answered).toBe(0);
    expect(t.effectful_calls).toBe(0);
    expect(t.exit_reason).toBe('iteration_cap');
    expect(jobParked()).toBe(true);   // the engine queued its continuation
    expect(workState('w-long-job')).toBe('claimed');
  });

  // The waiting-on-owner pause reads "this turn parked its job" off the job's own task row: the job's next turn
  // picks the due up, so a job that parked and then genuinely asks the owner something and stops pauses its task,
  // and the PM does not push an agent that is waiting on the owner.
  it('CONTROL AFTER A PARK: a later turn that genuinely asks the owner and stops still pauses the task', async () => {
    seedInFlightTask();
    await readOnlyTurnAcrossTheCheckpoint({ narrate: 'Starting on the research folder now.' });
    expect(workState('w-long-job')).toBe('claimed');
    expect(jobParked()).toBe(true);   // the park dated the job's task
    dueNow();

    // The continuation: it reads nothing more, asks the owner a real question and stops. No park this time.
    // A second begins right after its pickup write, which must still count as written in this turn.
    const nextSecond = Math.ceil(Date.now() / 1000) * 1000 + 1000;
    vi.useFakeTimers({ toFake: ['Date'], now: nextSecond - 10 });
    mockDb.current!.function('second_begins', () => { vi.setSystemTime(nextSecond + 10); return null; });
    mockDb.current!.exec(`CREATE TEMP TRIGGER after_pickup AFTER UPDATE ON work WHEN OLD.next_attempt_at IS NOT NULL
      AND NEW.next_attempt_at IS NULL BEGIN SELECT second_begins(); END`);
    callModelSpy.mockResolvedValue({
      content: 'I have read everything I can reach. Should I include the archived folder too, or stop here?',
      toolCalls: [], inputTokens: 100, outputTokens: 5, stopReason: 'end_turn',
    });
    await runV2Turn('primary');
    vi.useRealTimers();

    const second = turnRows()[1];
    expect(second).toEqual(expect.objectContaining({ turn_number: 2, answered: 1, effectful_calls: 0 }));
    expect(second.exit_reason).not.toBe('iteration_cap');
    expect(jobParked(), 'the job turn cleared the due and parked nothing').toBe(false);
    expect(workState('w-long-job')).toBe('paused');
  });

  it('CONTROL: a turn that genuinely handed the ball back (answered, did nothing, no park) still pauses, and the owner\'s next word does NOT reopen it (R-V333-5)', async () => {
    // The PHASE-2 T1 adjudication #2 rule is NARROWED, not removed. Same task, same reply,
    // no checkpoint: the agent spoke and stopped, so the work waits on the owner.
    seedInFlightTask();
    mockDb.current!.prepare('UPDATE work SET updated_at = ? WHERE id = ?').run(Date.now() + 5_000, 'w-long-job');
    callModelSpy.mockResolvedValue({
      content: 'I have read the first half. Do you want the second half summarised too, or only the first?',
      toolCalls: [], inputTokens: 100, outputTokens: 5, stopReason: 'end_turn',
    });
    await runV2Turn('primary');
    expect(turnRows()).toEqual([expect.objectContaining({ exit_reason: 'answered', answered: 1, effectful_calls: 0 })]);
    expect(workState('w-long-job')).toBe('paused');

    // The owner answers mid-job. t139 round 2 (R-V333-5) DELETED the automatic reopen edge: the
    // owner's message no longer flips the task back by itself — the agent resumes it with the
    // tracker when the message is the answer. Was: `expect(reopened.n).toBe(1)`.
    insertMessage({
      id: 'msg-user-2', agentId: 'primary', role: 'user', content: 'Both halves, please.',
      turnNumber: 2, channel: 'dashboard', senderId: 'owner', conversationId: 'conv-primary',
      inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }),
    });
    callModelSpy.mockResolvedValue({
      content: 'On it.', toolCalls: [], inputTokens: 100, outputTokens: 5, stopReason: 'end_turn',
    });
    await runV2Turn('primary');
    const reopened = mockDb.current!.prepare(
      `SELECT COUNT(*) AS n FROM work_events WHERE work_id = 'w-long-job' AND kind = 'transition'
         AND json_extract(payload, '$.from') = 'paused' AND json_extract(payload, '$.to') = 'claimed'
         AND json_extract(payload, '$.by') = 'owner'`,
    ).get() as { n: number };
    expect(reopened.n).toBe(0);
    expect(workState('w-long-job')).toBe('paused');
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// (a) t125 — A CONTINUATION NEVER COUNTS AS OWING A PERSON. The preflight hands the turn
// `waitingConvs[0]?.oldest`: `undefined` when nobody is waiting, never `null`.
// ════════════════════════════════════════════════════════════════════════════════
describe('t137 (a): a continuation that ends quietly after its tools ends quietly', () => {
  it('the parked job\'s continuation reads, returns nothing, and exits `no_reply_intended` — no retry, no steer, no "empty reply" notice', async () => {
    seedInFlightTask();
    // The owner's ask turn speaks, then parks. (Round 3, R-V333-8: the held-back narration no
    // longer closes the ask; the owner withdraws it so nobody is left waiting — this clause's shape.)
    await readOnlyTurnAcrossTheCheckpoint({ narrate: 'Starting on the research folder now.' });
    ownerWithdrawsTheAsk();
    // The next turn is the job's own, served from its task row with NO waiting conversation, so `triggerRow`
    // is undefined.
    expect(jobParked()).toBe(true);
    dueNow();
    expect(mockDb.current!.prepare(`SELECT state FROM work WHERE kind = 'ask'`).all()).toEqual([{ state: 'abandoned' }]);
    pendingWakeups.clear();
    enqueueSteerSpy.mockClear();

    const modelCalls = await readsThenSaysNothing();

    expect(modelCalls).toBe(2);
    expect(emptyReplySteers()).toBe(0);
    expect(turnRows()[1]).toEqual(expect.objectContaining({ turn_number: 2, exit_reason: 'no_reply_intended', answered: 0 }));
    expect(systemRowsOfTurn(2)).toEqual([]);
  });

  it('CONTROL: the SAME empty ending on a turn a person IS waiting on still gets the required reply', async () => {
    const modelCalls = await readsThenSaysNothing();
    expect(modelCalls).toBe(4);
    expect(callModelSpy.mock.calls[3][0].forceReply).toBe(true);
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// NO TOTAL-TIME CAP. Elapsed time never stops a job and nothing is said to the owner about it; a job stretch that
// moved nothing ends without parking and its task records the stall for the PM's own ladder.
// ════════════════════════════════════════════════════════════════════════════════
describe('t137: a long job is never cut off by elapsed time', () => {
  it('a park, then a job stretch that moved nothing: it stops without parking, and nothing is said to anyone', async () => {
    mockDb.current!.prepare(
      `INSERT INTO agents (id, name, model_id, status, config, classification)
       VALUES ('pm', 'PM', 'test-model', 'idle', '{}', 'sensei')`,
    ).run();
    seedInFlightTask();
    // The first turn speaks to the owner and serves the ask, then parks; the second is the job's own stretch.
    await readOnlyTurnAcrossTheCheckpoint({ narrate: 'Starting on the research folder now.' });
    expect(jobParked(), 'the first stretch parked').toBe(true);
    dueNow();
    await readOnlyTurnAcrossTheCheckpoint();
    expect(jobParked(), 'the stalled stretch parks nothing').toBe(false);
    expect(turnRows().map((t) => t.exit_reason)).toEqual(['iteration_cap', 'iteration_cap']);
    expect(checkAndCompactSpy).not.toHaveBeenCalled();
    // The only system row is the agent's own working note from the first turn — its own words.
    expect(messageRows().filter((m) => m.role === 'system').map((m) => m.content))
      .toEqual(['[working-note] Starting on the research folder now.']);
    expect(workState('w-long-job')).toBe('claimed');
    // The PM was never handed the job: nothing landed in its inbox. (The PM is present here,
    // so a hand-off WOULD land; the PM-offline arm is the clause below.)
    expect(mockDb.current!.prepare(`SELECT COUNT(*) AS n FROM messages WHERE agent_id = 'pm'`).get()).toEqual({ n: 0 });
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// BACKWARDS LIFECYCLE — what must still hold around a silent park.
// ════════════════════════════════════════════════════════════════════════════════
describe('t137 lifecycle: the park stays honest around stops and stale work', () => {
  it('the PM is offline (no PM agent exists): the job parks and its next stretch runs exactly the same', async () => {
    seedInFlightTask();
    await readOnlyTurnAcrossTheCheckpoint({ narrate: 'Starting on the research folder now.' });
    expect(jobParked()).toBe(true);
    dueNow();
    await readOnlyTurnAcrossTheCheckpoint();
    expect(turnRows().map((t) => t.exit_reason)).toEqual(['iteration_cap', 'iteration_cap']);
    expect(workState('w-long-job')).toBe('claimed');
  });
});

// ════════════════════════════════════════════════════════════════════════════════════════
// ROUND 2 (R-V333-3) — THE 75-CALL CHECKPOINT IS HOUSEKEEPING TOO, AND THE CIRCLING VERDICT IT
// CARRIED NOW REACHES THE AGENT. Same shape as the 15-minute park: nothing in the owner's chat;
// the PM's verdict travels as a rider notice on the events lane (model-visible on the next turn).
// ════════════════════════════════════════════════════════════════════════════════════════
describe('t137 round 2: the 75-call checkpoint writes nothing to the owner', () => {
  async function seventyFiveReadsThenTheCap(): Promise<void> {
    let call = 0;
    callModelSpy.mockImplementation(async () => {
      call++;
      return {
        content: call === 1 ? 'Starting on the research folder now.' : '',
        toolCalls: [{ id: `tc-cap-${call}`, name: 'file_read', arguments: { path: `/research/file-${call}.txt` } }],
        inputTokens: 100, outputTokens: 5, stopReason: 'tool_use',
      };
    });
    executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) => (
      { toolCallId: tc.id, name: tc.name, content: 'no such file', isError: true }));
    await runV2Turn('primary');
  }

  it('no system row, no chat broadcast of one — and the continuation is still scheduled', async () => {
    seedInFlightTask();
    await seventyFiveReadsThenTheCap();
    expect(jobParked()).toBe(true);   // positive control: the cap was reached
    expect(messageRows().filter((m) => m.role === 'system' && !m.content.startsWith('[working-note]')).map((m) => m.content))
      .toEqual([]);
    expect(chatBroadcasts().filter((m) => m.role === 'system' && !(m.content ?? '').startsWith('[working-note]'))).toEqual([]);
  });

});
