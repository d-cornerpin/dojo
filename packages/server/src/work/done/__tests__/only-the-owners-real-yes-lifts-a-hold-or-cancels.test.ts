// A quote proves the owner wrote it, not what it means: lifting their hold, cancelling their task and dropping their
// request each need the decision model to read the words as asking for that. Thanks, or no model, changes nothing.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { installJudgment } from '../../../agent/decision-hooks.js';
import { openTurnContext, endTurnContext } from '../../../agent/turn-context.js';
import { resumeExpiredPauses } from '../../../scheduler/runner.js';
import { dueScope } from '../../tracker-view.js';
import { setHold, holdOf } from '../hold.js';
import { freshBoard, call, stateOf, ownerSays, MAIN, TASK } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';

const THANKS = 'Thanks, looks good.';
const DOORS = [
  ['lifting their hold', 'work_update', { action: 'status', task_id: TASK, status: 'in_progress', user_quote: THANKS }],
  ['a retask of the held task', 'work_validate', { action: 'retask', task_id: TASK, directive: 'Redo the totals table and send it to the owner again.', user_quote: THANKS }],
  ['cancelling the task', 'work_validate', { action: 'decide', task_id: TASK, verdict: 'cancel', reason: 'The owner called it off', user_quote: THANKS }],
] as const;

async function thanked(said: boolean | null, name: string, args: Record<string, unknown>) {
  freshBoard(MAIN);
  expect(setHold(TASK, 'paused', 'the owner wants to look first', 'owner')).toEqual({ ok: true });
  const asked: string[] = [];
  installJudgment(async (question) => { asked.push(question); return said === null ? null : { [question.split('/')[1]]: said }; });
  const msg = ownerSays(THANKS);
  openTurnContext(MAIN).root = { kind: 'ask', id: msg, sourceMessageId: msg };
  try { return { ...await call(MAIN, name, args), asked }; } finally { endTurnContext(MAIN); }
}

describe('only the owner\'s real yes lifts a hold or cancels', () => {
  for (const [what, name, args] of DOORS) {
    for (const [why, said] of [['are read as a no', false], ['cannot be checked', null]] as const) {
      it(`${what}: words that ${why} change nothing`, async () => {
        const r = await thanked(said, name, args);
        expect(r.isError).toBe(true);
        expect(r.content).toContain('Nothing changed.');
        expect(r.asked).toEqual([name === 'work_validate' && args.action === 'decide' ? 'owner_words/calls_off' : 'owner_words/lifts_hold']);
        expect([stateOf(), holdOf(TASK)?.kind]).toEqual(['claimed', 'paused']);
      });
    }
    it(`${what}: a clear yes goes through`, async () => {
      const r = await thanked(true, name, args);
      expect(r.isError, r.content).toBe(false);
      expect(holdOf(TASK)).toBeNull();
    });
  }

  const UNTIL = 'Keep that on hold until Monday.';
  const MONDAY = '2099-01-05T09:00:00Z';
  async function onOwnerHold(words: string, status: Record<string, unknown>, daily = false) {
    freshBoard(MAIN);
    const start = Date.parse(MONDAY) - 3_600_000;
    if (daily) doneDb().prepare("UPDATE work SET scheduled_start = ?, next_run_at = ?, repeat_interval = 1, repeat_unit = 'days', schedule_status = 'waiting' WHERE id = ?").run(start, start, TASK);
    setHold(TASK, 'paused', 'the owner wants to look first', 'owner');
    const asked: string[] = [];
    // The model reads UNTIL as a new time for the hold and as nothing else.
    installJudgment(async (question) => {
      const [, means] = question.split('/');
      asked.push(means);
      return { [means]: words === UNTIL && means === 'changes_hold' };
    });
    const msg = ownerSays(words);
    openTurnContext(MAIN).root = { kind: 'ask', id: msg, sourceMessageId: msg };
    try { return { ...await call(MAIN, 'work_update', { action: 'status', task_id: TASK, user_quote: words, ...status }), asked }; } finally { endTurnContext(MAIN); }
  }

  it('words about a new time change their hold', async () => {
    const r = await onOwnerHold(UNTIL, { status: 'paused', resume_at: MONDAY });
    expect(r.content).toMatch(/^\[OK\]/);
    expect(r.asked).toEqual(['changes_hold']);
    expect(holdOf(TASK)).toMatchObject({ kind: 'paused', reason: 'the owner wants to look first', until: Date.parse(MONDAY) });
  });

  it('words about a new time pause a repeating task until then, and it runs again after it', async () => {
    const r = await onOwnerHold(UNTIL, { status: 'paused', resume_at: MONDAY }, true);
    expect(r.content).toMatch(/^Schedule paused.*resumes by itself/);
    expect(r.content).toContain('takes the place of the owner\'s');
    expect(holdOf(TASK)).toBeNull();
    const schedule = () => doneDb().prepare('SELECT is_paused, paused_until FROM work WHERE id = ?').get(TASK);
    expect(schedule()).toEqual({ is_paused: 1, paused_until: Date.parse(MONDAY) });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(MONDAY) + 60_000 });
    try { resumeExpiredPauses(); } finally { vi.useRealTimers(); }
    const due = doneDb().prepare(`SELECT 1 FROM work w WHERE w.id = ? AND ${dueScope('w')}`).get(TASK, Date.parse(MONDAY) + 2 * 86_400_000);
    expect(due).toBeTruthy();
  });

  it.each([
    ['the same words do not lift it', UNTIL, { status: 'in_progress' }, 'lifts_hold'],
    ['thanks gives it no new time', THANKS, { status: 'paused', resume_at: MONDAY }, 'changes_hold'],
    ['thanks does not turn it into a block', THANKS, { status: 'blocked', notes: 'need the vendor login first' }, 'changes_hold'],
  ])('%s', async (_why, words, status, means) => {
    const r = await onOwnerHold(words, status);
    expect(r.content).toContain('Nothing changed.');
    expect(r.asked).toEqual([means]);
    expect(holdOf(TASK)).toMatchObject({ kind: 'paused', reason: 'the owner wants to look first', until: null });
  });

  it('their thanks never drops their request', async () => {
    freshBoard();
    installJudgment(async () => ({ calls_off: false }));
    const asked = ownerSays('Compare three budget earbuds.', { at: -5000 });
    doneDb().prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at)
      VALUES (?, 'ask', ?, 'owner', 'ask', ?, 'claimed', 'ask', 1, 0, 'Compare three budget earbuds', ?, ?)`).run(`ask:${asked}`, MAIN, asked, Date.now(), Date.now());
    ownerSays(THANKS);
    const r = await call(MAIN, 'work_close_request', { id: `ask:${asked}`, disposition: 'dropped', note: THANKS });
    expect(r.content).toMatch(/^Not dropped: .*calling the work off/);
    expect(stateOf(`ask:${asked}`)).toBe('claimed');
  });
});
