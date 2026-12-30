// What the nightly pass hands the Trainer: the household's finished work and a few lessons a night, each with the
// saved technique closest to it and how the work went; never its own batches, never a subject the owner put away.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, getReadOnlyDb: () => mockDb.current, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
const sent: string[] = [];
vi.mock('../../agent/a2a-notice.js', () => ({
  deliverA2ANotice: async (e: { payload: string }) => { sent.push(e.payload); return { delivered: true, threadId: `t${sent.length}`, messageId: `batch-${sent.length}` }; },
}));
vi.mock('../../agent/agent-notice.js', () => ({ postAgentNotice: vi.fn() }));
const meaning = vi.hoisted(() => ({ hits: [] as Array<{ sourceId: string; similarity: number }>, down: false, onlyFor: '' }));
vi.mock('../../memory/vector-search.js', () => ({
  vectorSearchMany: async () => [{}],
  vectorSearch: async (query: string) => {
    if (meaning.down) throw new Error('no embedding service');
    return query.startsWith(meaning.onlyFor) ? meaning.hits : [];
  },
}));

import { runMigrations } from '../../db/migrations.js';
import { runDistillationCycle } from '../distillation.js';
import { tookSteps } from './the-steps-of-a-finished-task.js';

const DAY = 24 * 60 * 60 * 1000;
function done(id: string, title: string, o: { requester?: string; goal?: string } = {}): void {
  const T = Date.now(), db = mockDb.current!;
  db.prepare("INSERT INTO deliveries (id, agent_id, tool, channel, outcome) VALUES (?, 'agent-x', 'send_message', 'chat', 'delivered')").run(`del-${id}`);
  db.prepare(`INSERT INTO work (id, kind, agent_id, requester, requester_id, root_kind, root_id, state, intent, wakes, closes_thread, title, goal, opened_at, updated_at, closed_at, result_delivery_id)
     VALUES (?, 'task', 'agent-x', 'agent', ?, 'legacy', 'legacy', 'done', 'FYI', 0, 0, ?, ?, ?, ?, ?, ?)`)
    .run(id, o.requester ?? 'agent-x', title, o.goal ?? null, T, T, T, `del-${id}`);
  tookSteps(db, id, 'agent-x');
}
function lesson(id: string, cue: string, ageMs = 0): void {
  const at = Date.now() - ageMs;
  mockDb.current!.prepare(`INSERT INTO lessons (id, agent_id, task_id, cue, lesson, evidence_event_ids, confidence, component, created_at, expires_at)
     VALUES (?, 'agent-x', ?, ?, ?, '[1]', 0.7, 'technique', ?, ?)`).run(id, `task-${id}`, cue, 'x'.repeat(300), at, at + 90 * DAY);
}
function technique(id: string, state: string): void {
  mockDb.current!.prepare('INSERT INTO techniques (id, name, state, directory_path) VALUES (?, ?, ?, ?)').run(id, `Saved ${id}`, state, `/nowhere/${id}`);
}
const takeUpLastBatch = (): void => {
  mockDb.current!.prepare("INSERT OR IGNORE INTO agents (id, name, status) VALUES ('trainer', 'trainer', 'idle')").run();
  mockDb.current!.prepare("INSERT INTO messages (id, agent_id, role, content, created_at, served_by_turn) VALUES (?, 'trainer', 'user', 'batch', ?, 1)").run(`batch-${sent.length}`, Date.now());
};
const lessonsIn = (payload: string): string[] => [...payload.matchAll(/When: case (\d+)\n/g)].map((m) => m[1]);

beforeEach(() => { sent.length = 0; meaning.hits = []; meaning.down = false; meaning.onlyFor = ''; mockDb.current = new Database(':memory:'); runMigrations(); });
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('what the nightly pass gives the Trainer', () => {
  it('its own nightly batches never become a pattern to learn', async () => {
    for (let i = 0; i < 3; i++) done(`b${i}`, 'Technique distillation (engine, one batch per dreaming cycle)', { requester: 'system' });
    await runDistillationCycle();
    expect(sent).toHaveLength(0);
  });

  it('sends five lessons a night, oldest first, and the next five once those were taken up', async () => {
    for (let i = 0; i < 12; i++) lesson(`l${i}`, `case ${i}`, (20 - i) * 1000);
    await runDistillationCycle();
    takeUpLastBatch();
    await runDistillationCycle();
    expect(sent.map(lessonsIn)).toEqual([['0', '1', '2', '3', '4'], ['5', '6', '7', '8', '9']]);
  });

  it('names the saved technique closest to a lesson', async () => {
    technique('mail-filter', 'draft');
    meaning.hits = [{ sourceId: 'mail-filter', similarity: 0.8 }];
    lesson('a', 'case 1');
    await runDistillationCycle();
    expect(sent[0]).toContain('Closest saved technique: "Saved mail-filter" (mail-filter, draft)');
  });

  it('names none when the closest one is for something else', async () => {
    technique('mail-filter', 'published');
    meaning.hits = [{ sourceId: 'mail-filter', similarity: 0.58 }];
    lesson('a', 'case 1');
    await runDistillationCycle();
    expect(sent[0]).not.toContain('Closest saved technique');
  });

  it('a subject the owner put away comes back neither as a pattern nor as a lesson', async () => {
    technique('status-mail', 'archived');
    meaning.hits = [{ sourceId: 'status-mail', similarity: 0.8 }];
    for (let i = 0; i < 3; i++) done(`w${i}`, `Send weekly status email 6/${i + 1}`);
    lesson('s', 'case 1');
    await runDistillationCycle();
    expect(sent).toHaveLength(0);
  });

  it('put-away lessons do not stand in the way of newer ones', async () => {
    technique('status-mail', 'archived');
    meaning.hits = [{ sourceId: 'status-mail', similarity: 0.8 }];
    meaning.onlyFor = 'old subject';
    for (let i = 0; i < 5; i++) lesson(`old${i}`, `old subject ${i}`, (20 - i) * 1000);
    lesson('new', 'case 9');
    await runDistillationCycle();
    expect(lessonsIn(sent[0])).toEqual(['9']);
    expect(sent[0]).not.toContain('old subject');
  });

  it('holds a pattern back while the search by meaning is down, and still sends a lesson', async () => {
    technique('mail-filter', 'published');
    meaning.down = true;
    for (let i = 0; i < 3; i++) done(`w${i}`, `Send weekly status email 6/${i + 1}`);
    lesson('a', 'case 1');
    await runDistillationCycle();
    expect(sent[0]).not.toContain('status email');
    expect(sent[0]).toContain('case 1');
  });

  it('sees repeated work with a title in another alphabet', async () => {
    for (let i = 0; i < 3; i++) done(`c${i}`, `Проверить счета за месяц ${i}`);
    await runDistillationCycle();
    expect(sent).toHaveLength(1);
  });

  it.each([['Chinese', '整理发票'], ['Japanese', '請求書の整理'], ['Korean', '청구서 정리']])('sees repeated work with a short title in %s', async (_script, title) => {
    for (let i = 0; i < 3; i++) done(`k${i}`, `${title} ${i}`);
    await runDistillationCycle();
    expect(sent).toHaveLength(1);
  });

  it.each(['Report', '做'])('a title that says too little is still no pattern: %s', async (title) => {
    for (let i = 0; i < 3; i++) done(`n${i}`, `${title} ${i}`);
    await runDistillationCycle();
    expect(sent).toHaveLength(0);
  });

  it('the record goes back no further than the days the pattern was found in', async () => {
    for (let i = 0; i < 3; i++) done(`r${i}`, 'Compare supplier invoices');
    const call = mockDb.current!.prepare("INSERT INTO audit_log (id, agent_id, action_type, target, result, detail, root_id, created_at) VALUES (?, 'agent-x', 'tool_call', 'exec', 'success', ?, 'r2', datetime('now', ?))");
    call.run('a-old', 'a call of long ago', '-9 days');
    call.run('a-new', 'a call of this week', '-6 days');
    await runDistillationCycle();
    expect(sent[0]).toContain('a call of this week');
    expect(sent[0]).not.toContain('a call of long ago');
  });

  it('shows how the latest one went, not only its title', async () => {
    for (let i = 0; i < 3; i++) done(`d${i}`, 'Compare supplier invoices', { goal: 'Totals agree' });
    mockDb.current!.prepare("INSERT INTO work_events (work_id, kind, actor, payload, created_at) VALUES ('d2', 'handed_in', 'agent-x', ?, ?)")
      .run(JSON.stringify({ note: 'Matched by invoice number, then compared totals', outcome: 'done' }), Date.now());
    mockDb.current!.prepare("INSERT INTO agents (id, name, status) VALUES ('other', 'other', 'idle')").run();
    mockDb.current!.prepare("INSERT INTO messages (id, agent_id, role, content, created_at) VALUES ('chat', 'other', 'user', 'unrelated chat that mentions d2', ?)").run(Date.now());
    await runDistillationCycle();
    expect(sent[0]).toContain('Matched by invoice number');
    expect(sent[0]).not.toContain('unrelated chat');
  });

  it('asks once that every example be made up, taking nothing from a run', async () => {
    for (let i = 0; i < 3; i++) done(`e${i}`, 'Compare supplier invoices');
    lesson('a', 'case 1');
    await runDistillationCycle();
    expect(sent[0].split('Make every example and counterexample up: take no value, count or wording of it from a run.')).toHaveLength(2);
  });
});
