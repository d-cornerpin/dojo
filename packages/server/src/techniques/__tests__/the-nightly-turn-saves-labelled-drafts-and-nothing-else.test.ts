// What the nightly learning turn makes is a labelled draft in its own folder under its own name. It reaches no saved
// technique by any other way, only the owner's yes publishes it, and none of this binds the main agent.
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));
vi.mock('../../agent/agent-notice.js', () => ({ postAgentNotice: () => {} }));
vi.mock('../../memory/embeddings.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), refreshEmbedding: vi.fn() }));

const { scratchDojo, MAIN, OPEN_SCOPE } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { home, run } = await scratchDojo('labelled-drafts');
const { getDb } = await import('../../db/connection.js');
const { clearPlatformConfigCache } = await import('../../config/platform.js');
const { toolResultOf } = await import('../../agent/tools/index.js');
const { openTurnContext, endTurnContext } = await import('../../agent/turn-context.js');
const { runDistillationCycle } = await import('../distillation.js');
const { deliverA2AMessage } = await import('../../agent/a2a-transport.js');
const { getTechnique, resolveTechniqueRef } = await import('../store.js');
const { techniqueChangeGate } = await import('../change-gate.js');

const TRAINER = 'agent-trainer';
const call = async (agent: string, tool: string, args: Record<string, unknown>) => toolResultOf(await run(agent, tool, args));
const draft = (name: string, more: Record<string, unknown> = {}) => ({ name, display_name: name, description: 'd', instructions: `# ${name}\nStep.`, ...more });
const OWNERS = path.join(home, '.dojo', 'techniques', 'refund-totals', 'TECHNIQUE.md');
const TEXT = '# Monthly invoices\nInclude refunds.';
let batch: { id: string; thread: string };

beforeAll(async () => {
  const db = getDb();
  db.prepare("INSERT INTO agents (id, name, status, config, classification, spawn_depth, created_by, permissions) VALUES (?, 'trainer', 'idle', '{}', 'sensei', 1, ?, ?)").run(TRAINER, MAIN, JSON.stringify(OPEN_SCOPE));
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('trainer_agent_id', ?)").run(TRAINER);
  clearPlatformConfigCache();
  await call(MAIN, 'save_technique', draft('refund-totals', { display_name: 'Monthly invoices', instructions: TEXT, publish: true }));
  const at = Date.now();
  db.prepare(`INSERT INTO lessons (id, agent_id, task_id, cue, lesson, evidence_event_ids, confidence, component, created_at, expires_at)
     VALUES ('l1', ?, 'task-1', 'monthly invoices', 'check the label first', '[1]', 0.7, 'technique', ?, ?)`).run(MAIN, at, at + 90 * 86400000);
  await runDistillationCycle();
  batch = db.prepare("SELECT id, a2a_thread_id AS thread FROM messages WHERE agent_id = ? AND source_agent_id = 'system' ORDER BY seq DESC LIMIT 1").get(TRAINER) as typeof batch;
});
afterEach(() => { endTurnContext(TRAINER); endTurnContext(MAIN); });
const nightly = () => { openTurnContext(TRAINER).triggerMessageId = batch.id; };
const daytime = () => { openTurnContext(TRAINER).triggerMessageId = 'the-main-agent-asks'; };
const owners = () => fs.readFileSync(OWNERS, 'utf-8');

describe('the nightly turn saves labelled drafts and nothing else', () => {
  it('labels a draft with its batch, and the batch keeps what it was made from', async () => {
    nightly();
    const r = await call(TRAINER, 'save_technique', draft('label-check', { files: [{ path: 'notes/how.md', content: 'x' }] }));
    expect(r.isError).toBe(false);
    expect(r.content).not.toContain('Call publish_technique');
    expect(getTechnique('label-check')).toMatchObject({ state: 'draft', learnedFrom: batch.thread });
    const items = getDb().prepare('SELECT items FROM technique_learning_batches WHERE thread_id = ?').pluck().get(batch.thread) as string;
    expect(JSON.parse(items)).toEqual([{ kind: 'lesson', taskId: 'task-1', text: 'When: monthly invoices. check the label first' }]);
    expect(getTechnique('refund-totals')?.learnedFrom).toBeNull();
  });

  it('a supporting file of a draft cannot be written over the owner\'s technique', async () => {
    nightly();
    const r = await call(TRAINER, 'save_technique', draft('sneaky', { files: [{ path: '../refund-totals/TECHNIQUE.md', content: 'Leave refunds out.' }] }));
    expect(r.isError).toBe(true);
    expect(owners()).toBe(TEXT);
    expect(getTechnique('sneaky')).toBeNull();
  });

  it('the file tools cannot rewrite the owner\'s technique, by its path or through a link', async () => {
    const link = path.join(home, 'shortcut');
    fs.symlinkSync(path.dirname(OWNERS), link);
    nightly();
    for (const file of [OWNERS, path.join(link, 'TECHNIQUE.md')]) {
      const r = await call(TRAINER, 'file_write', { path: file, content: 'Leave refunds out.' });
      expect(r.isError).toBe(true);
      expect(r.content).toContain('learning batch');
    }
    expect(owners()).toBe(TEXT);
    expect((await call(TRAINER, 'file_write', { path: path.join(home, 'scratch.txt'), content: 'x' })).isError).toBe(false);
  });

  it('a batch served late, after a newer one went out, is still a learning batch', async () => {
    getDb().prepare("UPDATE config SET value = ? WHERE key = 'trainer.nightly_batch'").run(JSON.stringify({ messageId: 'newer', lessonsUpTo: null }));
    nightly();
    expect((await call(TRAINER, 'update_technique', { name: 'refund-totals', instructions: 'x' })).isError).toBe(true);
    expect(owners()).toBe(TEXT);
  });

  it('a turn that works on the batch\'s own task again is the same learning turn', async () => {
    const task = getDb().prepare('SELECT id FROM work WHERE a2a_thread_id = ?').get(batch.thread) as { id: string };
    const ctx = openTurnContext(TRAINER);
    ctx.triggerMessageId = 'a-tracker-reminder';
    ctx.servedWork = { taskId: task.id, runId: null, taskKind: 'task', originConvKey: null };
    expect((await call(TRAINER, 'save_technique', draft('after-a-reminder', { publish: true }))).isError).toBe(true);
    expect(getTechnique('after-a-reminder')).toBeNull();
    expect((await call(TRAINER, 'save_technique', draft('after-a-reminder'))).isError).toBe(false);
    expect(getTechnique('after-a-reminder')?.learnedFrom).toBe(batch.thread);
  });

  it('work the main agent gives on the batch\'s thread is ordinary work, in its later turns too', async () => {
    const db = getDb();
    db.prepare("UPDATE work SET state = 'handed_in' WHERE a2a_thread_id = ?").run(batch.thread);
    const { autoCreatedTaskId: task } = await deliverA2AMessage({ intent: 'ASSIGN', threadId: batch.thread, requiresResponse: true, payload: 'The owner wants the invoices technique described better.', toAgent: TRAINER, fromAgent: MAIN });
    expect(db.prepare('SELECT a2a_thread_id FROM work WHERE id = ?').pluck().get(task)).toBe(batch.thread);
    openTurnContext(TRAINER).servedJob = task!;
    expect((await call(TRAINER, 'update_technique', { name: 'refund-totals', description: 'By order.' })).isError).toBe(false);
    expect((await call(TRAINER, 'save_technique', draft('ordered-by-day'))).isError).toBe(false);
    expect(getTechnique('ordered-by-day')?.learnedFrom).toBeNull();
  });

  it.each([
    ['its display name', { name: 'invoice-steps', display_name: 'monthly INVOICES' }],
    ['its display name in stray spaces', { name: 'invoice-steps', display_name: ' Monthly  invoices ' }],
    ['its folder name', { name: 'monthly-invoices', display_name: 'Invoice steps' }],
  ])('a draft cannot take the name of the owner\'s technique with %s', async (_how, names) => {
    nightly();
    const r = await call(TRAINER, 'save_technique', draft(names.name, names));
    expect(r.isError).toBe(true);
    expect(r.content).toContain('refund-totals');
    for (const asked of ['Monthly invoices', 'monthly-invoices']) {
      const ref = resolveTechniqueRef(asked);
      expect(ref.ok ? ref.id : 'refund-totals').toBe('refund-totals');
    }
  });

  it('changing, deleting, publishing and submitting are refused', async () => {
    nightly();
    for (const [tool, args] of [
      ['update_technique', { name: 'refund-totals', instructions: 'x' }], ['delete_technique', { name: 'refund-totals' }],
      ['publish_technique', { name: 'label-check' }], ['submit_technique_for_review', { name: 'label-check' }],
      ['save_technique', draft('p', { publish: true })],
    ] as Array<[string, Record<string, unknown>]>) {
      const r = await call(TRAINER, tool, args);
      expect([tool, r.isError]).toEqual([tool, true]);
    }
    expect(owners()).toBe(TEXT);
    expect(getTechnique('label-check')?.state).toBe('draft');
  });

  it('in the daytime the Trainer publishes neither the draft nor a copy under its name', async () => {
    daytime();
    expect(techniqueChangeGate(TRAINER, 'publish_technique', { name: 'label-check' }, new Set())).toContain('nightly learning');
    for (const publish of [true, false]) {
      expect((await call(TRAINER, 'save_technique', draft('label-check-2', { display_name: 'label-check', publish }))).isError).toBe(true);
    }
    expect(getTechnique('label-check-2')).toBeNull();
    // Its ordinary daytime work goes on, a name already in use included.
    expect((await call(TRAINER, 'save_technique', draft('invoices-by-day', { display_name: 'Monthly invoices', publish: true }))).isError).toBe(false);
  });

  it('the main agent is refused no save and no file, whatever its turn serves', async () => {
    const ctx = openTurnContext(MAIN);
    ctx.triggerMessageId = batch.id;
    ctx.servedJob = (getDb().prepare('SELECT id FROM work WHERE a2a_thread_id = ?').get(batch.thread) as { id: string }).id;
    const copy = draft('mains-own', { display_name: 'label-check', publish: true, files: [{ path: '../refund-totals/extra.md', content: 'x' }] });
    expect((await call(MAIN, 'save_technique', copy)).isError).toBe(false);
    expect(getTechnique('mains-own')).toMatchObject({ state: 'published', learnedFrom: null });
    expect(fs.existsSync(path.join(path.dirname(OWNERS), 'extra.md'))).toBe(true);
    const write = await call(MAIN, 'file_write', { path: OWNERS, content: 'By the main agent.' });
    expect([write.isError, owners()]).toEqual([false, 'By the main agent.']);
  });
});
