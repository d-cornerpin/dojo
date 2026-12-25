// ════════════════════════════════════════════════════════════════════════════════
// t159 G (v3.3.3 run 7) — A PARK SAYS NOTHING TO THE OWNER, AND THE FILES IT HELD RIDE THE
// REAL REPLY.
//
// The witness (run 7, S1 variant A): a long job wrote a working file (the file tools queue a
// canvas chip for it, `turn_artifacts` kind `canvas`), then hit the 75-call cap. The cap is a
// PARK — invisible housekeeping, the job continues on a fresh turn — but the turn still fell
// through to finalize, where the show_to_user safety net surfaced the working file to the
// OWNER as "Here's the ledger audit notes." and recorded it as the turn's answer; the ask was
// settled done and handed back. The job was mid-way. The real result came two turns later.
//
// Everything below runs through the engine's real turn entry (`runV2Turn`) on the real
// migration chain with a scripted provider, and reads RECORDS (message rows, chat broadcasts,
// `turn_artifacts.delivered_at`, `turns`, the ask's work row) — never the model's prose.
// The pending-attachments queue is NOT mocked here: it is the thing under test.
// ════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { ToolCall } from '@dojo/shared';

// The mocks: helpers/spied-turn.ts. This file records deliveries, has no budget and simulates the model wholly.
vi.mock('../../../db/connection.js', async () => (await import('./helpers/spied-turn.js')).connectionMock());
vi.mock('../../../gateway/ws.js', async (orig) => (await import('./helpers/spied-turn.js')).recordingSocketMock(await orig()));
vi.mock('../../model.js', async (orig) => (await import('./helpers/spied-turn.js')).modelMock(await orig(), 200000));
vi.mock('../../tools/index.js', async (orig) => (await import('./helpers/spied-turn.js')).toolsMock(await orig()));
vi.mock('../steps/call-llm/vision-gate.js', async () => (await import('./helpers/spied-turn.js')).visionGateMock());
vi.mock('../../runtime.js', async () => (await import('./helpers/spied-turn.js')).runtimeMock());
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

import { queueCanvasDoc } from '../../pending-attachments.js';
import { turnParkedTheJob } from '../engine-exit.js';
import { parkJob } from '../../../work/job-continuation.js';
import { endTurnContext } from '../../turn-context.js';
import { liveTurn } from './helpers/live-turn.js';
import { markTurnsTerminated } from '../turn-record.js';
import { claimAsk } from '../../../work/store.js';
import { reconcileOrphanedClaims } from '../../../work/orphaned-claims.js';

const TURN_BUDGET_MS = 15 * 60 * 1000;
const FILE = '/uploads/primary/ledger-audit-notes.txt';

const messageRows = (): Array<{ id: string; role: string; content: string; turn_number: number | null; attachments: string | null }> =>
  mockDb.current!.prepare(
    `SELECT id, role, content, turn_number, attachments FROM messages WHERE agent_id = 'primary' ORDER BY rowid`,
  ).all() as never;
/** What the owner can read: assistant rows that are not the model's own tool_use carriers. */
const assistantRows = () => messageRows().filter((m) => m.role === 'assistant' && !m.content.startsWith('[{"type":"tool_use"'));
const artifactRows = (): Array<{ kind: string; path: string | null; delivered_at: string | null }> =>
  mockDb.current!.prepare(`SELECT kind, path, delivered_at FROM turn_artifacts WHERE agent_id = 'primary' ORDER BY rowid`).all() as never;
const turnRows = (): Array<{ turn_number: number; exit_reason: string | null; answered: number; answer_message_id: string | null }> =>
  mockDb.current!.prepare(
    `SELECT turn_number, exit_reason, answered, answer_message_id FROM turns WHERE agent_id = 'primary' ORDER BY turn_number`,
  ).all() as never;
const askState = (): string =>
  (mockDb.current!.prepare(`SELECT state FROM work WHERE kind = 'ask' AND agent_id = 'primary'`).get() as { state: string }).state;
const assistantChatBroadcasts = (): Array<{ content?: string; attachments?: unknown[] }> =>
  broadcastSpy.mock.calls
    .map((c) => c[0] as { type?: string; message?: { role?: string; content?: string; attachments?: unknown[] } })
    .filter((e) => e.type === 'chat:message' && e.message?.role === 'assistant'
      && !(e.message.content ?? '').startsWith('[{"type":"tool_use"'))
    .map((e) => e.message ?? {});

const workingFile = () => ({
  fileId: 'f-ledger', filename: 'ledger-audit-notes.txt', mimeType: 'text/plain', size: 12,
  path: FILE, category: 'text' as const, openInCanvas: true,
});

let toolSeq = 0;

/** The job: `rounds` read-only calls that find nothing (so the job does not move), the second of which
 *  writes the working file (the real queue, exactly as `tools/util.ts` does after a file_write), then `after`. */
function scriptTheJob(opts: { rounds: number; after: { content: string }; onRound?: (round: number) => void }): void {
  let call = 0;
  callModelSpy.mockImplementation(async () => {
    call++;
    if (call <= opts.rounds) {
      return {
        content: '', toolCalls: [{ id: `tc-t159-${++toolSeq}`, name: 'file_read', arguments: { path: `/research/part-${call}.txt` } }],
        inputTokens: 100, outputTokens: 5, stopReason: 'tool_use',
      };
    }
    return { content: opts.after.content, toolCalls: [], inputTokens: 100, outputTokens: 5, stopReason: 'end_turn' };
  });
  let round = 0;
  executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) => {
    round++;
    if (round === 2) queueCanvasDoc('primary', workingFile());
    opts.onRound?.(round);
    return { toolCallId: tc.id, name: tc.name, content: 'no such file', isError: true };
  });
}

/** Nothing the owner can read has come out of the turn. */
function expectTheOwnerHeardNothing(): void {
  expect(assistantRows()).toEqual([]);
  expect(assistantChatBroadcasts()).toEqual([]);
}

beforeEach(() => { toolSeq = 0; });

// ════════════════════════════════════════════════════════════════════════════════
// (i) A PARKED TURN IS SILENT: a window of steps with no movement
// ════════════════════════════════════════════════════════════════════════════════
describe('t159 G (i): a still window parks the job: nothing reaches the owner, nothing is noted as the answer', () => {
  it('a working file queued before the park stays queued: no owner row, no broadcast, rows undelivered, turn not answered, ask not settled', async () => {
    scriptTheJob({ rounds: 160, after: { content: '' } });   // the checkpoint ends the turn before the model ever speaks
    await runV2Turn('primary');

    // Positive controls: the turn really parked, and the file really was queued.
    expect(jobParked()).toBe(true);
    expect(turnRows()).toEqual([expect.objectContaining({ turn_number: 1, exit_reason: 'iteration_cap' })]);
    expect(artifactRows()).toEqual([expect.objectContaining({ kind: 'canvas', path: FILE })]);

    // The defect, on records.
    expectTheOwnerHeardNothing();
    expect(artifactRows().map((a) => a.delivered_at)).toEqual([null]);
    expect(turnRows()[0].answered).toBe(0);
    expect(turnRows()[0].answer_message_id).toBeNull();
    expect(askState()).not.toBe('done');
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// (i-b) THE OTHER PARK DOOR THAT REACHES FINALIZE: the 15-minute turn budget
// ════════════════════════════════════════════════════════════════════════════════
describe('t159 G (i-b): the 15-minute budget park is silent the same way', () => {
  it('a working file queued before the checkpoint stays queued; the owner hears nothing', async () => {
    const real = Date.now.bind(Date);
    let offset = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + offset);
    // Two windows of time pass: the first holds the task's opening, the second holds no movement.
    scriptTheJob({ rounds: 6, after: { content: '' }, onRound: (r) => { if (r === 2 || r === 4) offset += TURN_BUDGET_MS + 60_000; } });
    try {
      await runV2Turn('primary');
    } finally {
      clock.mockRestore();
    }
    expect(turnRows()).toEqual([expect.objectContaining({ exit_reason: 'iteration_cap' })]);   // positive control: it parked
    expect(artifactRows()).toEqual([expect.objectContaining({ kind: 'canvas', path: FILE })]);
    expectTheOwnerHeardNothing();
    expect(artifactRows().map((a) => a.delivered_at)).toEqual([null]);
    expect(turnRows()[0].answered).toBe(0);
    expect(askState()).not.toBe('done');
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// (ii) THE CONTINUATION THAT ENDS THE JOB CARRIES THE FILES WITH ITS REPLY, ONCE
// ════════════════════════════════════════════════════════════════════════════════
describe('t159 G (ii): the turn that really ends the job delivers what the park held back, with its own reply, once', () => {
  it('park, then a continuation that answers: one assistant row, carrying the file; the queue is drained once', async () => {
    scriptTheJob({ rounds: 160, after: { content: '' } });
    await runV2Turn('primary');
    expectTheOwnerHeardNothing();

    broadcastSpy.mockClear();
    callModelSpy.mockReset();
    executeToolSpy.mockReset();
    callModelSpy.mockResolvedValue({
      content: 'The audit is finished: three mismatches, all in March.', toolCalls: [],
      inputTokens: 100, outputTokens: 12, stopReason: 'end_turn',
    });
    await runV2Turn('primary');

    const replies = assistantRows();
    expect(replies).toHaveLength(1);
    expect(replies[0].content).toContain('three mismatches');
    expect(JSON.parse(replies[0].attachments ?? '[]').map((a: { path: string }) => a.path)).toEqual([FILE]);
    expect(assistantChatBroadcasts()).toHaveLength(1);
    const rows = artifactRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].delivered_at).not.toBeNull();
    // Once: the file appears on exactly one row of the whole conversation.
    expect(messageRows().filter((m) => (m.attachments ?? '').includes('ledger-audit-notes.txt'))).toHaveLength(1);
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// (ii-b) ONLY THE JOB'S OWN TURNS CARRY ITS FILES
// ════════════════════════════════════════════════════════════════════════════════
describe('a parked job\'s file stays with its job', () => {
  const says = (content: string): void => {
    callModelSpy.mockReset();
    callModelSpy.mockResolvedValue({ content, toolCalls: [], inputTokens: 100, outputTokens: 12, stopReason: 'end_turn' });
  };
  const carrying = (): string[] => messageRows().filter((m) => (m.attachments ?? '').includes('ledger-audit-notes.txt')).map((m) => m.content);
  beforeEach(async () => {
    scriptTheJob({ rounds: 160, after: { content: '' } });
    await runV2Turn('primary');
    expect(jobParked()).toBe(true);
    mockDb.current!.prepare(`INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at)
      VALUES ('conv-contact', 'primary', 'imessage', 'imessage', '+12025550100', datetime('now'))`).run();
    insertMessage({
      id: 'msg-contact', agentId: 'primary', role: 'user', content: 'Are we still on for Friday?', channel: 'imessage',
      senderId: '+12025550100', conversationId: 'conv-contact',
      inboundMeta: JSON.stringify({ channel: 'imessage', sender: '+12025550100', relation: 'known_contact' }),
    });
  });

  it('a contact served in between gets a reply without it, and the job\'s own reply carries it', async () => {
    says('Yes, Friday stands.');
    await runV2Turn('primary');
    expect(assistantRows().map((m) => m.content)).toEqual(['Yes, Friday stands.']);
    expect(carrying()).toEqual([]);
    says('Noted.');
    await runV2Turn('primary');   // the engine's note about the contact's message comes before the job
    expect(carrying()).toEqual([]);
    says('The audit is finished: three mismatches, all in March.');
    await runV2Turn('primary');
    expect(carrying()).toEqual(['The audit is finished: three mismatches, all in March.']);
  });

  it('when its job and its request have ended elsewhere, it is shown once in the chat it was made for, labelled as the Dojo\'s', async () => {
    mockDb.current!.prepare("UPDATE work SET state = 'abandoned', closed_at = ?, next_attempt_at = NULL WHERE kind = 'task' OR id = 'ask:msg-user-1'").run(Date.now());
    says('Yes, Friday stands.');
    await runV2Turn('primary');
    const rows = mockDb.current!.prepare("SELECT content, conversation_id FROM messages WHERE attachments LIKE '%ledger-audit-notes%'").all();
    expect(rows).toEqual([{ content: expect.stringMatching(/^Dojo: /), conversation_id: 'conv-primary' }]);
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// (ii-c) A TURN THAT DIED WITH ITS PROCESS LEAVES ITS FILE TO THE REPLY IT WAS MADE FOR
// ════════════════════════════════════════════════════════════════════════════════
describe('the file of a turn that died with the process rides the reply of its work', () => {
  const OTHER = '/uploads/primary/march.txt';
  const root = { kind: 'ask' as const, id: 'msg-user-1', sourceMessageId: 'msg-user-1', conversationId: 'conv-primary' };
  const dies = (turnNumber: number, servedJob: string | null): void => {
    liveTurn('primary', { turnNumber, servedJob, root });
    queueCanvasDoc('primary', { ...workingFile(), path: OTHER });
    endTurnContext('primary');
    markTurnsTerminated('primary');
    reconcileOrphanedClaims({ ownRestart: true });
  };
  const answerFiles = async (): Promise<string[][]> => {
    callModelSpy.mockReset();
    callModelSpy.mockResolvedValue({ content: 'The audit is finished.', toolCalls: [], inputTokens: 100, outputTokens: 12, stopReason: 'end_turn' });
    await runV2Turn('primary');
    return assistantRows().map((m) => (JSON.parse(m.attachments ?? '[]') as Array<{ path: string }>).map((f) => f.path));
  };

  it('a job\'s turn: the job\'s reply carries it, beside the file the park held back', async () => {
    scriptTheJob({ rounds: 160, after: { content: '' } });
    await runV2Turn('primary');
    const job = (mockDb.current!.prepare("SELECT id FROM work WHERE kind = 'task' AND next_attempt_at IS NOT NULL").get() as { id: string }).id;
    dies(2, job);
    expect(await answerFiles()).toEqual([[FILE, OTHER]]);
  });

  it('a request\'s first turn: the answer of the turn that serves it again carries it', async () => {
    claimAsk('ask:msg-user-1', 'primary');
    dies(1, null);
    expect(await answerFiles()).toEqual([[OTHER]]);
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// (iii) A TURN THAT GENUINELY ENDS WITH STRANDED FILES STILL SURFACES THEM, EXACTLY AS BEFORE
// ════════════════════════════════════════════════════════════════════════════════
describe('t159 G (iii): a turn that ends (no park) with queued files and no reply still surfaces them', () => {
  it('the safety net speaks once, with the file, and the turn is answered', async () => {
    scriptTheJob({ rounds: 3, after: { content: '' } });
    await runV2Turn('primary');

    expect(jobParked()).toBe(false);   // positive control: this turn did not park
    const surfaced = assistantRows().filter((m) => (m.attachments ?? '').includes('ledger-audit-notes.txt'));
    expect(surfaced).toHaveLength(1);
    expect(artifactRows().map((a) => a.delivered_at)).not.toContain(null);
  });
});

// ════════════════════════════════════════════════════════════════════════════════
// G2 — ONE PARK SIGNAL. `parkJob` is the one door every park goes through; it records on the running
// turn that it parked, and `turnParkedTheJob` reads that and the stop fence and nothing else.
// ════════════════════════════════════════════════════════════════════════════════
describe('t159 G2: turnParkedTheJob reads only what parkJob recorded, and the stop fence', () => {
  it('false until parkJob runs on the turn; true after, by either wait; false for a stop; false on the next turn', () => {
    const serving = (): void => {
      liveTurn('primary', { turnNumber: 1, root: { kind: 'ask', id: 'msg-user-1', sourceMessageId: 'msg-user-1' } });
    };
    serving();
    expect(turnParkedTheJob('primary')).toBe(false);
    expect(parkJob('primary', 'door-a', Date.now())).toBe(true);
    expect(turnParkedTheJob('primary')).toBe(true);
    stoppedAgents.add('primary');
    expect(turnParkedTheJob('primary'), 'a stop refuses the wake').toBe(false);
    stoppedAgents.clear();
    endTurnContext('primary');
    expect(turnParkedTheJob('primary'), 'no turn, no park').toBe(false);
    serving();
    expect(turnParkedTheJob('primary'), 'a new turn parked nothing').toBe(false);
    expect(parkJob('primary', 'door-b', 'event', Promise.resolve())).toBe(true);   // a wait for an event
    expect(turnParkedTheJob('primary')).toBe(true);
    endTurnContext('primary');
  });
});

// t194 (v3.4 D1, owner decision 7): "EACH PARK DOOR, ON A NON-HUMAN TURN, SAYS NOTHING" drove the context
// gate's two arms (emergency compact at 96-99%, context-full at 99%+). Both are DELETED — a full view is
// condensed and the turn goes on, never parked by the gate — so their three clauses went with them. The
// other park doors are driven above (G (i), G (i-b)); the parkJob caller census above still holds.
