// A request that waits on a task is served again when the task ends. A turn that each time only opens a new task and says
// nothing is not served without end: at the bound the person is told. A turn that told them something, or finished
// other work, does not count, nor does a job handed in as finished.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../agent/access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { insertMessage } from '../../memory/message-store.js';
import { recordDelivery } from '../../agent/v2/deliveries.js';
import { asTurn } from '../../agent/turn-context.js';
import { freshReplyDb, testDb, AGENT, PERSON, T0 } from '../../agent/v2/__tests__/helpers/reply-sender.js';
import { textFrom } from '../../agent/v2/__tests__/helpers/parked-agent.js';
import { openTrackerTask } from '../tracker-store.js';
import { transition } from '../store.js';
import { decide } from '../done/decide.js';
import { handIn } from '../done/hand-in.js';
import { askOf, servedBy, turnEnds } from './helpers/a-request-handed-back.js';
import { failureLines } from './helpers/a-request-given-up.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: T0 });
  freshReplyDb(runMigrations);
  textFrom('m-1', PERSON, { relation: 'known_contact' });
});

const task = (title: string, forRequest: boolean): string => openTrackerTask({ title, assignedTo: AGENT, createdBy: AGENT, status: 'in_progress',
  origin: forRequest ? { kind: 'user_direct', sourceMessageId: 'm-1' } : { kind: null } } as never);

const closedByOwner = (job: string): void => { expect(decide({ workId: job, deciderAgentId: null, verdict: 'owner_done', reason: 'checked' }).kind).toBe('decided'); };
/** The job's worker hands it in as finished, with a confirmed receipt of its own as the proof. */
function handedInFinished(job: string): void {
  testDb().prepare(`INSERT INTO tool_receipts (id, agent_id, tool, tier, verified, basis, recipient, task_id, created_at)
    VALUES (?, ?, 'calendar_create', 1, 1, 'provider-id', 'dock', ?, datetime(? / 1000, 'unixepoch'))`).run(`r-${job}`, AGENT, job, Date.now());
  expect(handIn({ workId: job, by: { kind: 'worker', agentId: AGENT }, outcome: 'finished', items: [{ kind: 'receipt', ref: `r-${job}` }], note: 'Dock inspected and booked' })).toMatchObject({ kind: 'handed_in' });
}

/** Turn `turn` takes the request up, does `also`, and ends with the request waiting on a new task, which `ends` then ends. */
function serve(turn: number, also: (turn: number) => void, ends: (job: string) => void): void {
  servedBy('m-1', turn);
  testDb().prepare("INSERT INTO turns (agent_id, turn_number, started_at, answered) VALUES (?, ?, datetime(? / 1000, 'unixepoch'), 0)").run(AGENT, turn, Date.now());
  also(turn);
  const job = task(`Check dock ${turn}`, true);
  testDb().prepare('UPDATE work SET next_attempt_at = ? WHERE id = ?').run(Date.now() + 60_000, job);
  turnEnds(turn, 'iteration_cap', { parkedTask: job });
  expect(askOf('m-1').state).toBe('blocked');
  vi.advanceTimersByTime(120_000);
  ends(job);
}

/** How many times the request was served, up to eight, and how it stands. */
function served(also: (turn: number) => void = () => {}, ends = closedByOwner): [number, string, number] {
  let turn = 0;
  while (turn < 8 && askOf('m-1').state === 'open') serve(++turn, also, ends);
  return [turn, askOf('m-1').state, failureLines().length];
}

describe('a request whose jobs end in silence', () => {
  it('is served three times more, then the person is told', () => {
    expect(served()).toEqual([4, 'blocked', 1]);
  });

  it('is not given up while each turn tells the person how it goes', () => {
    expect(served((turn) => {
      const messageId = `progress-${turn}`;
      insertMessage({ id: messageId, agentId: AGENT, role: 'assistant', content: `Dock ${turn} is next.`, conversationId: `conv-${PERSON}`, displayKind: 'agent-text' } as never);
      asTurn(AGENT, { turnNumber: turn, root: null, convKey: null }, () => recordDelivery({ agentId: AGENT, tool: 'imessage_send', channel: 'imessage',
        recipientId: PERSON, conversationId: `conv-${PERSON}`, outcome: 'delivered', messageId }));
      testDb().prepare("UPDATE deliveries SET created_at = datetime(? / 1000, 'unixepoch') WHERE message_id = ?").run(Date.now(), messageId);
    })).toEqual([8, 'open', 0]);
  });

  it('is not given up while each job is handed in as finished', () => {
    expect(served(() => {}, handedInFinished)).toEqual([8, 'open', 0]);
  });

  it('is given up when each job is handed in as one that cannot be done', () => {
    expect(served(() => {}, (job) => {
      expect(handIn({ workId: job, by: { kind: 'worker', agentId: AGENT }, outcome: 'cant_be_done', note: 'The gate was locked',
        items: [{ kind: 'remainder', ref: 'Inspection of the dock', facts: { reason: 'The gate was locked and nobody had the key' } }] })).toMatchObject({ kind: 'handed_in' });
    })).toEqual([4, 'blocked', 1]);
  });

  it('is not given up while each turn finishes another task', () => {
    expect(served((turn) => {
      const other = task(`Write up dock ${turn}`, false);
      const r = asTurn(AGENT, { turnNumber: turn, root: null, convKey: null }, () => transition(other, { to: 'handed_in', by: 'agent', actorId: AGENT, reason: 'written up' }));
      expect(r.kind).toBe('applied');
    })).toEqual([8, 'open', 0]);
  });
});
