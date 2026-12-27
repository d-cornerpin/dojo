import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
vi.hoisted(() => {
  const home = (globalThis as { __dojoRealHomedir?: () => string }).__dojoRealHomedir;
  if (home && !process.env.PLAYWRIGHT_BROWSERS_PATH)
    process.env.PLAYWRIGHT_BROWSERS_PATH = home() + '/Library/Caches/ms-playwright';
});
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
const callModelSpy = vi.fn();

vi.mock('../../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-read-of-read', 'dojo.db'),
  };
});
vi.mock('../../model.js', async () => {
  const actual = await vi.importActual<typeof import('../../model.js')>('../../model.js');
  return { ...actual, callModel: (...a: unknown[]) => callModelSpy(...a), getContextWindow: () => 200000 };
});
vi.mock('../../runtime.js', () => ({
  getAgentRuntime: () => ({ handleMessage: async () => undefined }),
}));
vi.mock('../../../memory/assembler.js', () => ({
  assembleContext: async () => ({ systemPrompt: '<system prompt>', messages: [{ role: 'user', content: 'hello' }] }),
}));
vi.mock('../../../costs/tracker.js', async () => ({
  ...(await vi.importActual<typeof import('../../../costs/tracker.js')>('../../../costs/tracker.js')),
  recordCost: vi.fn(),
}));
vi.mock('../../../memory/embeddings.js', () => ({
  queueEmbedding: vi.fn(),
  generateEmbedding: async () => new Float32Array([1, 0, 0, 0]),
  storeEmbedding: async () => {
    /* not exercised */
  },
  refreshEmbedding: () => {
    /* not exercised */
  },
}));
vi.mock('../../../router/scorer.js', () => ({
  scoreQuery: () => ({ tier: 'standard', scores: [], rawScore: 0, confidence: 0.5, latencyMs: 0 }),
}));
vi.mock('../../../router/selector.js', () => ({
  selectModel: vi.fn(),
  logRouterDecision: vi.fn(),
  getSystemModel: () => null,
}));
vi.mock('../../../logger.js', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  setLogBroadcast: vi.fn(),
  readLogEntries: () => [],
}));
import { runV2Turn } from '../loop.js';
import { runMigrations } from '../../../db/migrations.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';

// A fresh agent per case: the rule's window lives in the process, keyed by agent and turn.
let MAIN = '';
let run = 0;
let calls = 0;
beforeEach(() => {
  MAIN = `agent-main-${++run}`;
  calls = 0;
  const db = new Database(':memory:');
  mockDb.current = db;
  runMigrations();
  db.pragma('foreign_keys = ON');
  db.prepare(`INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')`).run();
  db.prepare(
    `INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled)
              VALUES ('m', 'p', 'M', 'm-1', '["tools"]', 200000, 1)`,
  ).run();
  db.prepare(
    `INSERT INTO agents (id, name, model_id, status, config, classification) VALUES (?, ?, 'm', 'idle', '{}', 'sensei')`,
  ).run(MAIN, MAIN);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  callModelSpy.mockReset();
  clearPlatformConfigCache();
});

import { createServer } from 'node:http';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { closeLive, liveBrowser } from '../../browser/live.js';
import { recoverBrowserRequests, openRequest } from '../../browser/handoff.js';
import { listActivity } from '../../../services/activity.js';
const server = createServer((req, res) => {
  if (req.url === '/statement') {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="statement.pdf"');
    res.end('%PDF-1.4\\nstatement');
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  if (req.url === '/ask') return void res.end('<title>Form</title><input id="name" value="kept"><button onclick="confirm(1)">Send</button>');
  res.end('<title>Report</title><button>Invoices</button><a href="/statement" download>Download statement</a>');
});
let url = '';
beforeEach(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
});
afterEach(async () => {
  await closeLive(MAIN);
  server.closeAllConnections();
  server.close();
  mockDb.current?.close();
  mockDb.current = null;
});
async function play(...steps: Array<Record<string, unknown> | string>) {
  callModelSpy.mockImplementation(async () => {
    const s = steps.shift() ?? 'Final report ready.';
    if (typeof s !== 'string' && s.action === 'deliver_download') {
      const last = mockDb
        .current!.prepare("SELECT content FROM messages WHERE role='tool' ORDER BY rowid DESC LIMIT 1")
        .pluck()
        .get() as string;
      s.download_id = last?.match(/d[0-9a-f]{8}/)?.[0] ?? 'missing';
    }
    const toolCalls = typeof s === 'string' ? [] : [{ id: 'call-' + ++calls, name: s.kind ? 'work_open' : 'web_browse', arguments: s }];
    return {
      content: typeof s === 'string' ? s : '',
      toolCalls,
      inputTokens: 1,
      outputTokens: 1,
      stopReason: toolCalls.length ? 'tool_use' : 'end_turn',
    };
  });
  await runV2Turn(MAIN);
}
const items = () => listActivity({ filter: 'all', q: '', before: null }).items;
async function begin() {
  expect((await submitUserMessage(MAIN, 'Get the statement.')).ok).toBe(true);
  await play({ action: 'navigate', url }, { action: 'hand_over', reason: 'Sign in here' }, 'Please sign in.');
  expect(openRequest(MAIN)?.reason).toBe('Sign in here');
  expect(items().some((i) => i.browser)).toBe(true);
}
async function giveBack() {
  const s = liveBrowser(MAIN)!;
  const id = await s.connect('phone', true);
  expect(await s.release('phone', id, true)).toBe(true);
  expect(openRequest(MAIN)).toBeNull();
}
const ask = (title: string, more = {}) => ({ kind: 'task', assigned_to: 'user', title, ...more });
const signIn = { action: 'hand_over', reason: 'Please sign in.' };
const waiting = () => listActivity({ filter: 'yours', q: '', before: null }).items.map((i) => [i.asks!.questions, i.browser?.reason]);
it.each([['before', [ask('Which bank?'), signIn]], ['after', [signIn, ask('Which bank?')]]])('a question %s a browser request leaves its button', async (_when, steps) => {
  await submitUserMessage(MAIN, 'Get the statement.');
  await play({ action: 'navigate', url }, ...steps, 'I need two things from you.');
  expect(waiting()).toEqual([[expect.arrayContaining(['Which bank?', 'Please sign in.']), 'Please sign in.']]);
  await giveBack();
  expect(waiting()).toEqual([[['Which bank?'], undefined]]);
});
it.each([['before', [ask('Please sign in'), signIn]], ['after', [signIn, ask('Please sign in')]]])('the same words %s the browser request are that request', async (_when, steps) => {
  await submitUserMessage(MAIN, 'Get the statement.');
  await play({ kind: 'task', title: 'Fetch the statement', goal: 'The PDF is saved' }, { action: 'navigate', url }, ...steps, 'Please sign in.');
  const id = mockDb.current!.prepare("SELECT id FROM work WHERE title = 'Fetch the statement'").pluck().get() as string;
  expect(waiting()).toEqual([[['Please sign in.'], 'Please sign in.']]);
  expect(holdOf(id)?.reason).toMatch(/^Waiting for the owner: Please sign in/);
  await giveBack();
  expect([waiting(), holdOf(id)]).toEqual([[], null]);
});
it('a silent return gets a second opportunity and a real Activity result', async () => {
  await begin();
  await giveBack();
  await play('', 'Statement complete.');
  expect(items().some((i) => i.text.includes('Statement complete.'))).toBe(true);
});
it('the next owner turn resumes without a keyword', async () => {
  await begin();
  expect((await submitUserMessage(MAIN, "OK, I'm in")).ok).toBe(true);
  await play({ action: 'state' }, 'Got it.');
  expect(openRequest(MAIN)).toBeNull();
  expect(mockDb.current!.prepare("select id from messages where origin_intent='browser_return'").all()).toHaveLength(0);
});
it.each(['before', 'during', 'after', 'delivered'])('restart %s return', async (phase) => {
  await begin();
  if (phase !== 'before') await giveBack();
  const db = mockDb.current!;
  if (phase === 'during') {
    const { startTurn } = await import('../turn-record.js');
    const id = db.prepare("SELECT id FROM messages WHERE origin_intent='browser_return'").pluck().get() as string;
    const n = startTurn({
      agentId: MAIN,
      kind: 'engine',
      subjectKind: 'engine_event',
      subjectId: id,
      rootKind: null,
      rootId: null,
      sourceMessageId: null,
      convKey: null,
    });
    db.prepare('update messages set served_by_turn=? where id=?').run(n, id);
    db.prepare("update turns set ended_at=datetime('now'),exit_reason='terminated' where turn_number=?").run(n);
  }
  if (phase === 'delivered') await play('Delivered before restart.');
  recoverBrowserRequests();
  await closeLive(MAIN);
  recoverBrowserRequests();
  expect(openRequest(MAIN)).toBeNull();
  expect(items().some((i) => i.browser)).toBe(false);
  const pending = db
    .prepare("select content from messages where origin_intent='browser_return' and served_by_turn is null")
    .pluck()
    .all();
  if (phase === 'delivered') {
    expect(pending).toHaveLength(0);
    return;
  }
  expect(pending).toHaveLength(1);
  expect(pending[0]).toContain('gone');
  await play('I checked the earlier receipt.');
  expect(items().some((i) => i.text.includes('earlier receipt'))).toBe(true);
});
import { seedTrackerTask } from '../../../work/__tests__/work-fixture.js';
import { claimOccurrence, runsReadyToCloseOnDelivery } from '../../../work/occurrences.js';
import { insertEngineEventIfAbsent } from '../../../memory/message-store.js';
import { holdOf, setHold } from '../../../work/done/hold.js';
function startJob(scheduled: boolean) {
  const db = mockDb.current!,
    now = Date.now(),
    taskId = 'check-task';
  seedTrackerTask(db, {
    id: taskId,
    title: 'Produce invoices',
    status: scheduled ? 'on_deck' : 'in_progress',
    agentId: MAIN,
    ...(scheduled
      ? {
          task_kind: 'notify',
          next_run_at: now,
          schedule_status: 'waiting',
          is_paused: 0,
          repeat_interval: 1,
          repeat_unit: 'days',
          attempts: 0,
        }
      : {}),
  });
  const runId = scheduled
    ? claimOccurrence({
        workId: taskId,
        sequence: 1,
        occurrenceMs: now,
        nowMs: now,
        nextRunMs: now + 86400000,
        agentId: MAIN,
      })
    : null;
  if (scheduled) expect(runId).toBeTruthy();
  const work = { taskId, runId, rootKind: runId ? 'occurrence' : 'tracker', rootId: runId ?? taskId };
  insertEngineEventIfAbsent({
    id: 'job',
    agentId: MAIN,
    originIntent: scheduled ? 'scheduler' : 'task',
    work,
    content: 'Prepare invoices',
  });
  return { db, taskId, runId };
}
it.each([false, true])('continues a multi-turn task, scheduled=%s', async (scheduled) => {
  const { db, taskId, runId } = startJob(scheduled);
  await play({ action: 'navigate', url }, { action: 'hand_over', reason: 'Sign in' }, '', 'Sign in to finish the job.');
  expect(items().some((i) => i.browser)).toBe(true);
  expect(openRequest(MAIN)?.work).toMatchObject({ taskId, runId });
  expect(holdOf(taskId)?.kind).toBe('paused');
  expect(runsReadyToCloseOnDelivery()).toHaveLength(0);
  await giveBack();
  expect(holdOf(taskId)).toBeNull();
  expect(db.prepare("select task_id,run_id from messages where origin_intent='browser_return'").get()).toEqual({
    task_id: taskId,
    run_id: runId,
  });
  expect(runsReadyToCloseOnDelivery()).toHaveLength(0);
  await play({ action: 'state' }, 'I retrieved the invoice.');
  expect(items().some((i) => i.text.includes('retrieved the invoice'))).toBe(true);
  if (scheduled) expect(runsReadyToCloseOnDelivery()).toHaveLength(1);
  expect(
    db.prepare("select served_by_turn from messages where origin_intent='browser_return'").pluck().get(),
  ).toBeTruthy();
});
it('delivers the returned job’s PDF to Activity as a private attachment', async () => {
  await begin();
  await giveBack();
  await play(
    { action: 'state' },
    { action: 'click', selector: 'a' },
    { action: 'downloads' },
    { action: 'deliver_download' },
    'Your statement is ready.',
  );
  expect(items().flatMap((i) => i.files.map((f) => f.name))).toContain('statement.pdf');
});
// The same local pages under another name: another site to the browser.
const elsewhere = () => url.replace('127.0.0.1', 'localhost');
const lastResult = () =>
  mockDb.current!.prepare("SELECT content FROM messages WHERE role='tool' ORDER BY rowid DESC LIMIT 1").pluck().get() as string;
const says = async (words: string) => expect((await submitUserMessage(MAIN, words)).ok).toBe(true);
const page = () => liveBrowser(MAIN)?.active?.page.url();
const events = () =>
  mockDb.current!.prepare("SELECT content FROM messages WHERE origin_intent='browser_return'").pluck().all() as string[];

it('an unrelated question leaves the waiting page and its request alone', async () => {
  await begin();
  await says('How is the weather tomorrow?');
  await play({ action: 'navigate', url: elsewhere() }, { action: 'click', selector: 'button' }, 'Sunny.');
  expect(page()).toBe(url + '/');
  await says('Press the first button on that page.');
  await play({ action: 'click', selector: 'button' }, 'Pressed.');
  expect(page()).toBe(url + '/');
  expect(openRequest(MAIN)?.reason).toBe('Sign in here');
  await says("OK, I'm in");
  await play({ action: 'close' }, { action: 'state' }, 'Got it.');
  expect(lastResult()).toContain('page that waited for the owner');
  expect(page()).toBe(url + '/');
  expect(openRequest(MAIN)).toBeNull();
});
it('a press without a second page open does not take the waiting page back', async () => {
  await begin();
  await says('Press it for me.');
  await play({ action: 'click', selector: 'button' }, 'I cannot see it yet.');
  expect(lastResult()).toContain('use state to take it back');
  expect(openRequest(MAIN)).not.toBeNull();
});
it('other work stays in its own browser when the owner returns the page, and its close never ends his', async () => {
  await begin();
  insertEngineEventIfAbsent({ id: 'other', agentId: MAIN, originIntent: 'task', content: 'Check the news' });
  const steps: Array<Record<string, unknown>> = [
    { action: 'navigate', url: elsewhere() }, { action: 'close' }, { action: 'close' }, { action: 'navigate', url: elsewhere() + '/one' },
    { action: 'state' }, { action: 'navigate', url: elsewhere() + '/two' },
  ];
  callModelSpy.mockImplementation(async () => {
    if (steps.length === 2) {
      expect(openRequest(MAIN)).not.toBeNull();
      await giveBack();
    }
    const s = steps.shift();
    return { content: s ? '' : 'News read.', toolCalls: s ? [{ id: 'call-' + ++calls, name: 'web_browse', arguments: s }] : [],
      inputTokens: 1, outputTokens: 1, stopReason: s ? 'tool_use' : 'end_turn' };
  });
  await runV2Turn(MAIN);
  expect(steps).toHaveLength(0);
  expect(page()).toBe(url + '/');
});
it('control taken without a request and left does not keep the agent out, and an open site question costs no form', async () => {
  await says('Open the form.');
  await play({ action: 'navigate', url: url + '/ask' }, 'Open.');
  const s = liveBrowser(MAIN)!;
  await s.connect('phone', true);
  await s.active!.page.fill('#name', 'typed by hand');
  void s.active!.page.click('button').catch(() => {});
  await expect.poll(() => !!s.control.dialog).toBe(true);
  s.control.revoke('phone');
  await says('Go on.');
  await play({ action: 'state' }, 'Going on.');
  expect(lastResult()).not.toContain('OWNER_ACTIVE');
  expect(await s.active!.page.inputValue('#name')).toBe('typed by hand');
  await s.connect('phone', true);
  s.control.revoke('phone');
  await says('Open the report.');
  await play({ action: 'navigate', url }, 'Open.');
  expect(page()).toBe(url + '/');
});
it('a routine answered in chat closes on its result, not on the invitation', async () => {
  const { runId } = startJob(true);
  await play({ action: 'navigate', url }, { action: 'hand_over', reason: 'Sign in' }, 'Please sign in.');
  await says("OK, I'm in");
  await play({ action: 'state' }, 'Thanks, I am looking.');
  expect(openRequest(MAIN)).toBeNull();
  expect(events()).toHaveLength(1);
  expect(runsReadyToCloseOnDelivery()).toHaveLength(0);
  await play('The balance is 25.');
  const [ready] = runsReadyToCloseOnDelivery();
  expect(ready.occurrenceId).toBe(runId);
  const line = mockDb.current!.prepare('SELECT m.content FROM deliveries d JOIN messages m ON m.id = d.message_id WHERE d.id = ?').pluck().get(ready.deliveryId);
  expect(line).toBe('The balance is 25.');
});
it('a run whose page came back is not closed before the agent has looked, though the next run is due', async () => {
  const { db, taskId, runId } = startJob(true);
  await play({ action: 'navigate', url }, { action: 'hand_over', reason: 'Sign in' }, 'Please sign in.');
  await giveBack();
  db.prepare("UPDATE work SET next_run_at = ?, schedule_status = 'running' WHERE id = ?").run(Date.now() - 1000, taskId);
  const { checkScheduledTasks } = await import('../../../scheduler/runner.js');
  await checkScheduledTasks();
  expect(db.prepare('SELECT state FROM work WHERE id = ?').pluck().get(runId)).toMatch(/open|claimed/);
  expect(db.prepare("SELECT swept_at FROM messages WHERE origin_intent='browser_return'").pluck().get()).toBeNull();
});
it.each([[['Please sign in.']], [['', '']]])('a waiting request stands in Activity whether or not the agent spoke, so the ladder leaves its task alone (%j)', async (words) => {
  const { db, taskId } = startJob(false);
  await play({ action: 'navigate', url }, { action: 'hand_over', reason: 'Sign in' }, ...words, '');
  expect(items().filter((i) => i.browser)).toHaveLength(1);
  const { runLadder } = await import('../../../work/done/ladder.js');
  const steps = () => db.prepare('SELECT count(*) FROM work_events WHERE work_id = ?').pluck().get(taskId);
  const before = steps();
  for (const day of [1, 2, 3]) await runLadder(Date.now() + day * 25 * 3600_000);
  expect(steps()).toBe(before);   // no hint, no review, no card
});
it('a restart long after Return still brings the agent back', async () => {
  await begin();
  await giveBack();
  const db = mockDb.current!;
  const { sweepBootStaleness } = await import('../../../work/work-reaper.js');
  db.prepare("UPDATE messages SET created_at = created_at - ? WHERE origin_intent='browser_return'").run(40 * 60_000);
  recoverBrowserRequests();
  sweepBootStaleness();
  const pending = () => db.prepare("SELECT count(*) FROM messages WHERE origin_intent='browser_return' AND served_by_turn IS NULL AND swept_at IS NULL").pluck().get();
  expect(pending()).toBe(1);
});
it('a restart while the agent works on the restart notice hands the notice back', async () => {
  await begin();
  recoverBrowserRequests();
  const db = mockDb.current!;
  const { startTurn } = await import('../turn-record.js');
  const id = db.prepare("SELECT id FROM messages WHERE origin_intent='browser_return'").pluck().get() as string;
  const n = startTurn({ agentId: MAIN, kind: 'engine', subjectKind: 'engine_event', subjectId: id, rootKind: null, rootId: null, sourceMessageId: null, convKey: null });
  db.prepare('UPDATE messages SET served_by_turn = ? WHERE id = ?').run(n, id);
  recoverBrowserRequests();
  expect(db.prepare('SELECT served_by_turn FROM messages WHERE id = ?').pluck().get(id)).toBeNull();
});
it('the owner ends the browser while it waits: the work is told the page is gone', async () => {
  await begin();
  await closeLive(MAIN);
  expect(openRequest(MAIN)).toBeNull();
  expect(events()).toEqual([expect.stringContaining('closed before Return')]);
});
it('a restart does not hand out a Return again that was answered', async () => {
  startJob(false);
  await play({ action: 'navigate', url }, { action: 'hand_over', reason: 'Sign in' }, 'Please sign in.');
  await giveBack();
  await play('Here is the result.');
  const db = mockDb.current!;
  const served = () => db.prepare("SELECT served_by_turn FROM messages WHERE origin_intent='browser_return'").pluck().get();
  const turn = served();
  expect(turn).toBeTruthy();
  db.prepare("UPDATE turns SET exit_reason = 'terminated' WHERE turn_number = ?").run(turn);
  recoverBrowserRequests();
  expect(served()).toBe(turn);
});
it('a hold the owner set while the page waited stays after Return', async () => {
  const { taskId } = startJob(false);
  await play({ action: 'navigate', url }, { action: 'hand_over', reason: 'Sign in' }, 'Please sign in.');
  expect(setHold(taskId, 'paused', 'Not this week', 'owner').ok).toBe(true);
  await giveBack();
  expect(holdOf(taskId)?.reason).toBe('Not this week');
});
it('a job that says nothing after Return is asked for its result', async () => {
  startJob(false);
  await play({ action: 'navigate', url }, { action: 'hand_over', reason: 'Sign in' }, 'Please sign in.');
  await giveBack();
  await play({ action: 'state' }, '', 'The invoice is here.');
  expect(items().some((i) => i.text.includes('The invoice is here.'))).toBe(true);
});
