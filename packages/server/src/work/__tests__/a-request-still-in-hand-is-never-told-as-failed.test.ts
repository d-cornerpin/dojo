// The failure line means that no answer can come any more. While something the request started still runs,
// none goes; when that has ended the request is served again, and only its own failure then is told.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../../agent/access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { recordHandOff, settleHandOff, tellAgentsOfCommandsCutByRestart } from '../../agent/background-commands.js';
import { insertMessage } from '../../memory/message-store.js';
import { recordDelivery } from '../../agent/v2/deliveries.js';
import { personFirstFor } from '../../agent/tools/person-first.js';
import { runWithToolCallId } from '../../agent/turn-state.js';
import { asTurn } from '../../agent/turn-context.js';
import { freshReplyDb, testDb, AGENT, PERSON, T0 } from '../../agent/v2/__tests__/helpers/reply-sender.js';
import { textFrom } from '../../agent/v2/__tests__/helpers/parked-agent.js';
import { liftAfterCommand, liftStandDowns, settleAsk, settleAskOnJobEnded } from '../ask-settlement.js';
import { reconcileOrphanedClaims } from '../orphaned-claims.js';
import { openTrackerTask } from '../tracker-store.js';
import { setHold } from '../done/hold.js';
import { decide } from '../done/decide.js';
import { askOf, countsOf, servedBy, turnEnds } from './helpers/a-request-handed-back.js';
import { failureLines, turnsEnd } from './helpers/a-request-given-up.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: T0 });
  freshReplyDb(runMigrations);
  textFrom('m-1', PERSON, { relation: 'known_contact' });
});
/** A task its agent opened for the request, worked by `holder`. */
const card = (holder = AGENT): string => openTrackerTask({ title: 'Check the north dock', assignedTo: holder, createdBy: AGENT, status: 'in_progress',
  origin: { kind: 'user_direct', sourceMessageId: 'm-1' } } as never);
const ends = (task: string): void => { expect(decide({ workId: task, deciderAgentId: null, verdict: 'owner_done', reason: 'the dock has no phone' }).kind).toBe('decided'); };
/** The turn that took the request up dies with its process. */
function diesInTurn(turn: number): void {
  servedBy('m-1', turn);
  testDb().prepare("INSERT INTO turns (agent_id, turn_number, started_at, answered) VALUES (?, ?, datetime('now'), 0)").run(AGENT, turn);
  reconcileOrphanedClaims();
}
const toldOwner = (): number => (testDb().prepare("SELECT COUNT(*) AS n FROM work_events WHERE kind = 'floor_ghosted'").get() as { n: number }).n;
/** The turn moved a command to the background and then ended with nothing said, even when asked for the reply. */
function silentWithCommand(turn = 1): string {
  servedBy('m-1', turn);
  const id = recordHandOff({ agentId: AGENT, pid: 0, what: 'npm run build', startedAt: Date.now() - 5_000, callId: `call-${turn}` })!;
  turnEnds(turn, 'no_reply_intended', { forcedEmpty: true });
  return id;
}

describe('a request still in hand is never told as failed', () => {
  it('a background command of its turn runs: no line; the command ends, the request is served again, and that failure is told', () => {
    const command = silentWithCommand();
    expect(askOf('m-1').state).toBe('blocked');
    expect(failureLines()).toEqual([]);
    settleHandOff(command, 'exit 0');
    liftAfterCommand(command);
    expect(askOf('m-1').state).toBe('open');
    turnsEnd('m-1', 2, 2, 'no_reply_intended', { forcedEmpty: true });
    expect(failureLines()).toHaveLength(1);
  });

  describe('a command that ends inside its own turn, which then ends with nothing said', () => {
    /** The turn takes the request up; its command goes to the background and ends before the turn does. */
    async function endsInItsTurn(turn: number, exit = 'no_reply_intended', extra: Parameters<typeof turnEnds>[2] = { forcedEmpty: true }, says = (_turn: number): void => {}): Promise<void> {
      servedBy('m-1', turn);
      testDb().prepare("INSERT INTO turns (agent_id, turn_number, started_at, answered, pickup_seq) VALUES (?, ?, datetime('now'), 0, (SELECT MAX(seq) FROM messages))").run(AGENT, turn);
      says(turn);
      const before = results();
      runWithToolCallId(AGENT, `call-${turn}`, () => personFirstFor(AGENT, 'npm run build').handedBack(undefined, Promise.resolve('exit 0')));
      await vi.waitFor(() => expect(results()).toBe(before + 1));
      turnEnds(turn, exit, extra);
      vi.advanceTimersByTime(120_000);
    }
    const results = (): number => (testDb().prepare("SELECT COUNT(*) AS n FROM messages WHERE origin_intent = 'background_command_done'").get() as { n: number }).n;

    it('no line; served again for the unread result, uncounted; the next empty turn is told', async () => {
      await endsInItsTurn(1);
      expect([askOf('m-1').state, failureLines().length, toldOwner()]).toEqual(['open', 0, 0]);
      expect(countsOf('m-1')).toEqual({ silence: 0, engine: 0 });
      turnsEnd('m-1', 2, 2, 'no_reply_intended', { forcedEmpty: true });
      expect([askOf('m-1').state, failureLines().length]).toEqual(['blocked', 1]);
    });

    it('the sixth cut turn: no line, served again', async () => {
      turnsEnd('m-1', 1, 5, 'brake');
      await endsInItsTurn(6, 'brake', {});
      expect([askOf('m-1').state, failureLines().length]).toEqual(['open', 0]);
    });

    it('a silent agent that starts one in each turn is not served without end', async () => {
      let turn = 1;
      for (; turn <= 20 && askOf('m-1').state === 'open'; turn++) await endsInItsTurn(turn);
      expect([askOf('m-1').state, failureLines().length, turn - 1]).toEqual(['blocked', 1, 7]);
    });

    it('nor one that also sends opening words each turn, which closed the request until the turn ended', async () => {
      const openingWords = (turn: number): void => {
        const messageId = `opening-${turn}`;
        insertMessage({ id: messageId, agentId: AGENT, role: 'assistant', content: 'Let me look at that.', conversationId: `conv-${PERSON}`, displayKind: 'agent-text' } as never);
        const deliveryId = asTurn(AGENT, { turnNumber: turn, root: null, convKey: null }, () => recordDelivery({ agentId: AGENT, tool: 'auto-route', channel: 'imessage',
          recipientId: PERSON, conversationId: `conv-${PERSON}`, outcome: 'delivered', messageId }));
        testDb().prepare("UPDATE deliveries SET created_at = datetime(? / 1000, 'unixepoch') WHERE message_id = ?").run(Date.now(), messageId);
        expect(deliveryId.kind).toBe('applied');
        settleAsk('ask:m-1', { agentId: AGENT, turnNumber: turn, at: 'delivery' });
        expect(askOf('m-1').state).toBe('done');
      };
      let turn = 1;
      for (; turn <= 20 && (turn === 1 || askOf('m-1').state === 'open'); turn++) await endsInItsTurn(turn, 'no_reply_intended', { forcedEmpty: true }, openingWords);
      expect([askOf('m-1').state, turn - 1]).toEqual(['blocked', 7]);
    });
  });

  it('three results spent, then a restart cuts the next command: the person is told', async () => {
    for (let turn = 1; turn <= 3; turn++) {
      const command = silentWithCommand(turn);
      vi.advanceTimersByTime(120_000);
      settleHandOff(command, 'exit 0');
      liftAfterCommand(command);
    }
    silentWithCommand(4);
    expect(failureLines()).toEqual([]);
    await tellAgentsOfCommandsCutByRestart();
    expect([askOf('m-1').state, failureLines().length]).toEqual(['blocked', 1]);
  });

  it('a silent agent whose command outlives each turn is not served without end', () => {
    let turn = 1;
    for (; turn <= 20 && askOf('m-1').state === 'open'; turn++) {
      const command = silentWithCommand(turn);
      vi.advanceTimersByTime(120_000);
      settleHandOff(command, 'exit 0');
      liftAfterCommand(command);
    }
    expect([askOf('m-1').state, failureLines().length, turn - 1]).toEqual(['blocked', 1, 4]);
  });

  it('a restart that cut the command has the request served again too', async () => {
    silentWithCommand();
    await tellAgentsOfCommandsCutByRestart();
    expect(askOf('m-1').state).toBe('open');
    expect(failureLines()).toEqual([]);
  });

  it('a message written before the hold does not have it served again, so the person is told; one written after it does', () => {
    turnsEnd('m-1', 1, 3);
    textFrom('m-2', PERSON, { relation: 'known_contact' });
    turnsEnd('m-1', 4, 4);
    expect([askOf('m-1').state, failureLines().length]).toEqual(['blocked', 1]);
    liftStandDowns(AGENT, `conv-${PERSON}`);
    expect(askOf('m-1').state).toBe('blocked');
    textFrom('m-3', PERSON, { relation: 'known_contact' });
    liftStandDowns(AGENT, `conv-${PERSON}`);
    expect(askOf('m-1').state).toBe('open');
  });

  it('a later answer in the conversation reached them: a silent turn after it is no failure', () => {
    turnsEnd('m-1', 1, 3);
    asTurn(AGENT, { turnNumber: 9, root: null, convKey: null }, () => recordDelivery({ agentId: AGENT, tool: 'imessage_send', channel: 'imessage',
      recipientId: PERSON, conversationId: `conv-${PERSON}`, outcome: 'delivered' }));
    testDb().prepare("UPDATE deliveries SET created_at = datetime(? / 1000, 'unixepoch')").run(Date.now());
    turnsEnd('m-1', 4, 4);
    expect(failureLines()).toEqual([]);
  });

  describe('a part of it still works: held on that, nobody told; the last part ends and the request is served again', () => {
    const heldQuietly = (): void => expect([askOf('m-1').state, failureLines().length, toldOwner()]).toEqual(['blocked', 0, 0]);

    it.each<[string, (task: string) => void, string?]>([
      ['its task is being worked', () => {}],
      ['its card is held by another agent', () => {}, 'agent-other'],
      ['its task is on hold until a time', (t) => { expect(setHold(t, 'paused', 'the shop opens at nine', AGENT, Date.now() + 3_600_000).ok).toBe(true); }],
      ['its task is scheduled for later', (t) => { testDb().prepare("UPDATE work SET state = 'open', schedule_status = 'waiting', next_run_at = ? WHERE id = ?").run(Date.now() + 3_600_000, t); }],
    ])('%s', (_name, put, holder) => {
      const task = card(holder);
      put(task);
      turnsEnd('m-1', 1, 4);
      heldQuietly();
      ends(task);
      expect(askOf('m-1').state).toBe('open');
    });

    it('two tasks: the first to end does not let it go; the owner holding the other one does', () => {
      const [own, other] = [card(), card('agent-other')];
      turnsEnd('m-1', 1, 4);
      ends(own);
      heldQuietly();
      expect(setHold(other, 'paused', 'not this week', 'owner').ok).toBe(true);
      expect(askOf('m-1').state).toBe('open');
    });

    it.each([['its turn ends with nothing said', 0], ['the process dies the sixth time', 5]])('its picture is still being made when %s, and then fails', (_name, cuts) => {
      turnsEnd('m-1', 1, cuts, 'brake');
      testDb().prepare(`INSERT INTO generation_jobs (id, kind, agent_id, model_id, provider_id, prompt, status, source_message_id)
        VALUES ('job-pic', 'image', ?, 'm', 'p', 'a tent', 'running', 'm-1')`).run(AGENT);
      if (cuts) diesInTurn(cuts + 1); else turnsEnd('m-1', 1, 1, 'no_reply_intended', { forcedEmpty: true });
      heldQuietly();
      testDb().prepare("UPDATE generation_jobs SET status = 'failed' WHERE id = 'job-pic'").run();
      settleAskOnJobEnded(AGENT, 'job-pic');
      expect(askOf('m-1').state).toBe('open');
    });
  });

  it('it set up a task that repeats: nobody is asked to send it again, the owner is told, and the next message has it served again', () => {
    testDb().prepare('UPDATE work SET repeat_interval = 1, repeat_unit = ? WHERE id = ?').run('days', card());
    turnsEnd('m-1', 1, 4);
    expect([askOf('m-1').state, failureLines().length, toldOwner()]).toEqual(['blocked', 0, 1]);
    textFrom('m-2', PERSON, { relation: 'known_contact' });
    liftStandDowns(AGENT, `conv-${PERSON}`);
    expect(askOf('m-1').state).toBe('open');
  });

  it('a helper still works on it when the process dies the sixth time: no line', () => {
    turnsEnd('m-1', 1, 5, 'brake');
    testDb().prepare("UPDATE work SET remaining_children = 1 WHERE id = 'ask:m-1'").run();
    diesInTurn(6);
    expect(askOf('m-1').state).toBe('blocked');
    expect(failureLines()).toEqual([]);
  });
});
