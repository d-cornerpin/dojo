// The worker's hint, the project manager's report and the owner's card say what a stuck task waits on, and since
// when, in the same words. A held task is held since its hold was set, whoever set it.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', async () => (await import('./helpers/ladder-world.js')).wsMock());
vi.mock('../../../agent/runtime.js', async () => (await import('./helpers/ladder-world.js')).runtimeMock());
vi.mock('../../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { runLadder } from '../ladder.js';
import { setHold } from '../hold.js';
import { runPMReview } from '../../../tracker/pm-agent.js';
import { renderInstant, renderClockTime } from '../../../memory/message-stamp.js';
import { freshBoard, call, MAIN, PM, WORKER, TASK } from './helpers/decision-world.js';
import { hintsTo, cards, lastReport, resetLadderWorld, anchorBack, pmCanRun, pmReviewEnded, turnTaken, MIN } from './helpers/ladder-world.js';
import { doneDb } from './helpers/done-db.js';

beforeEach(() => { freshBoard(); pmCanRun(PM); anchorBack(300 * MIN); resetLadderWorld(); });

describe('every message about a stuck task says the same', () => {
  it('the hint, the report and the card name the same hold and the time it was set', async () => {
    const at = Date.now();
    expect(setHold(TASK, 'blocked', 'the signed lease', MAIN).ok).toBe(true);
    // The worker's last movement was two hours before the hold.
    doneDb().prepare('UPDATE work SET opened_at = ?, updated_at = ?, hold_at = ? WHERE id = ?').run(at - 180 * MIN, at - 180 * MIN, at - 60 * MIN, TASK);
    doneDb().prepare('UPDATE work_events SET created_at = ? WHERE work_id = ?').run(at - 180 * MIN, TASK);
    const words = (clock: (ms: number) => string | null): string => `has been held since ${clock(at - 60 * MIN)}: blocked by ${MAIN}, waiting on: the signed lease.`;

    await runLadder(at);
    expect(hintsTo(WORKER)[0]).toContain(`"Write the report" ${words(renderInstant)}`);
    turnTaken(WORKER);
    await runLadder(at + 6 * MIN);
    await runPMReview();
    expect(lastReport(PM)).toContain(`STALLED: "Write the report" [${TASK}] ${words(renderInstant)}`);
    doneDb().prepare("UPDATE messages SET created_at = created_at + 600000 WHERE agent_id = ? AND origin_intent = 'pm_review'").run(PM);
    pmReviewEnded(PM);
    await runLadder(at + 12 * MIN);
    expect(cards.find((c) => c.cardKey === `stall:${TASK}`)?.error).toContain(`"Write the report" ${words(renderClockTime)}`);
  });

  it('a task reported for its refused hand-ins alone is not said to have had a hint', async () => {
    for (let i = 0; i < 3; i++) {
      await call(WORKER, 'work_update', { action: 'hand_in', task_id: TASK, outcome: 'finished', proof: [{ kind: 'file', ref: `/tmp/missing-${i}.pdf` }], note: 'Done' });
    }
    await runLadder(Date.now());
    await runPMReview();
    expect(hintsTo(WORKER)).toEqual([]);
    expect(lastReport(PM)).toContain(`STALLED: "Write the report" [${TASK}] has not moved since`);
    expect(lastReport(PM)).not.toContain("since the engine's hint");
  });
});
