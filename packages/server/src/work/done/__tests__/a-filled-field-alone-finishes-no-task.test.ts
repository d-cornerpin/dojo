// A control set on a page proves only that: the engine never hands a task in as finished on it. The worker may cite it where
// filling the form was the job, and the decider then reads what was set and that nothing is known to have been sent.
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', async () => (await import('./helpers/ladder-world.js')).wsMock());
vi.mock('../../../agent/runtime.js', async () => (await import('./helpers/ladder-world.js')).runtimeMock());
vi.mock('../../../memory/embeddings.js', () => ({ generateEmbedding: async () => { throw new Error('no embeddings here'); }, queueEmbedding: () => {}, storeEmbedding: async () => {}, refreshEmbedding: () => {} }));
vi.mock('../../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { engineHandIn } from '../hand-in.js';
import { recordAct } from '../../../agent/surface/receipt.js';
import { writeToolReceipt } from '../../../receipts/store.js';
import { openTurnContext, endTurnContext } from '../../../agent/turn-context.js';
import { freshBoard, deliveredToOwner, call, stateOf, PM, TASK, WORKER } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';
import { pmCanRun, resetLadderWorld, review } from './helpers/ladder-world.js';

/** The worker sets a control in a turn that serves the task. */
function setOnPage(action: string, control: string | string[], missed: string[] = []): void {
  openTurnContext(WORKER).servedWork = { taskId: TASK, runId: null, taskKind: null, originConvKey: null };
  recordAct(WORKER, 'web_browse', action, [control].flat(), missed);
  endTurnContext(WORKER);
}
const handIn = (proof: object[]) => call(WORKER, 'work_update', { action: 'hand_in', task_id: TASK, outcome: 'finished', proof, note: 'The form is filled in' });
const filed = () => JSON.parse((doneDb().prepare("SELECT payload FROM work_events WHERE work_id = ? AND kind = 'handed_in'").get(TASK) as { payload: string }).payload) as
  { outcome: string; items: { kind: string; ref: string }[] };

beforeEach(() => { resetLadderWorld(); freshBoard(); pmCanRun(PM); });
afterEach(() => vi.restoreAllMocks());

describe('a filled field and the task', () => {
  it('the engine does not hand a task in as finished on one filled field', () => {
    setOnPage('type', 'textbox "City"');
    engineHandIn(TASK, 'the worker went quiet');
    expect(filed().outcome).toBe('cant_be_done');
  });

  it('beside a real answer the engine cites the answer alone', () => {
    setOnPage('type', 'textbox "City"');
    const d = deliveredToOwner();
    engineHandIn(TASK, 'the worker went quiet');
    expect(filed()).toMatchObject({ outcome: 'finished', items: [{ kind: 'delivery', ref: d }] });
    expect(filed().items).toHaveLength(1);
  });

  it('a worker may cite it, and the decider reads what was set and what it does not show', async () => {
    setOnPage('fill', ['textbox "City"', 'checkbox "Automatic renewals"']);
    const r = await handIn([{ kind: 'receipt', ref: '' }]);
    expect(r.isError, r.content).toBe(false);
    expect(stateOf()).toBe('handed_in');
    expect(await review(PM)).toContain('web_browse, fill 2 of 2: textbox "City", checkbox "Automatic renewals". Read back in place; it does not show that anything was sent or saved');
    expect((await call(PM, 'work_validate', { action: 'open_proof', task_id: TASK, item: 0 })).content).toContain('Automatic renewals');
  });

  it('a form with a field that is not as asked is no proof by itself, and the refusal names the field', async () => {
    setOnPage('fill', 'textbox "City"', ['textbox "Phone"']);
    const refused = await handIn([{ kind: 'receipt', ref: '' }]);
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain('The form has fields not as asked: textbox "Phone"');
    setOnPage('type', 'textbox "Phone"');
    const [part, rest] = (doneDb().prepare('SELECT id FROM tool_receipts ORDER BY rowid').all() as { id: string }[]).map((r) => ({ kind: 'receipt', ref: r.id }));
    expect((await handIn([part, rest])).isError).toBe(false);
    expect(await review(PM)).toContain('web_browse, not as asked: textbox "Phone"; fill 1 of 2: textbox "City"');
  });

  it('a box the page took back before the hand-in is no longer on record as set, and the worker is told', async () => {
    const turn = openTurnContext(WORKER);
    turn.servedWork = { taskId: TASK, runId: null, taskKind: null, originConvKey: null };
    const undo = recordAct(WORKER, 'web_browse', 'check', ['checkbox "Renewals"']);
    turn.watched = [{ what: 'checkbox "Renewals"', place: 'page', on: null, back: async () => true, undo: () => undo('checkbox "Renewals"') }];
    const refused = await handIn([{ kind: 'receipt', ref: '' }]);
    endTurnContext(WORKER);
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain('The form has fields not as asked: checkbox "Renewals"');
    expect(refused.content).toContain('the page took back what you set');
  });

  it('a refused hand-in names it, and a real send is taken before it', async () => {
    setOnPage('type', 'textbox "City"');
    const refused = await handIn([]);
    expect(refused.content).toMatch(/kind:"receipt", ref:"[^"]+"} \(type: textbox "City"\)/);
    const sent = writeToolReceipt({ agentId: WORKER, tool: 'gmail_send', tier: 1, verified: true, basis: 'provider-id', recipient: 'someone@example.com', taskId: TASK });
    setOnPage('type', 'textbox "Hotel"');
    expect((await handIn([{ kind: 'receipt', ref: '' }])).isError).toBe(false);
    expect(filed().items).toMatchObject([{ kind: 'receipt', ref: sent }]);
  });
});
