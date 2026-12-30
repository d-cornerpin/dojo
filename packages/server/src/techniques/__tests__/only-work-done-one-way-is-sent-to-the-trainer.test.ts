// The nightly pass sends repeated work only when it has more than one step and was done the same way each time, and shows
// the Trainer every run it counted.
import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, getReadOnlyDb: () => mockDb.current, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
const sent: string[] = [];
vi.mock('../../agent/a2a-notice.js', () => ({
  deliverA2ANotice: async (e: { payload: string }) => { sent.push(e.payload); return { delivered: true, threadId: 't', messageId: 'b' }; },
}));
vi.mock('../../agent/agent-notice.js', () => ({ postAgentNotice: vi.fn() }));
vi.mock('../../memory/vector-search.js', () => ({ vectorSearchMany: async () => [{}], vectorSearch: async () => [] }));

import { runMigrations } from '../../db/migrations.js';
import { runDistillationCycle } from '../distillation.js';
import { tookSteps, type Step } from './the-steps-of-a-finished-task.js';

let at = 0;
function done(id: string, title: string, steps: Step[]): void {
  const db = mockDb.current!, T = Date.now() - 60_000 + (at += 1);
  db.prepare("INSERT INTO deliveries (id, agent_id, tool, channel, outcome) VALUES (?, 'desk', 'send_message', 'chat', 'delivered')").run(`del-${id}`);
  db.prepare(`INSERT INTO work (id, kind, agent_id, requester, requester_id, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at, closed_at, result_delivery_id)
     VALUES (?, 'task', 'desk', 'agent', 'main', 'legacy', 'legacy', 'done', 'FYI', 0, 0, ?, ?, ?, ?, ?)`).run(id, title, T, T, T, `del-${id}`);
  tookSteps(db, id, 'desk', steps);
}

beforeEach(() => { sent.length = 0; mockDb.current = new Database(':memory:'); runMigrations(); });
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

it('a job of one step is no procedure, however often it was done, also with the tracker and the report around it', async () => {
  for (let i = 0; i < 5; i++) {
    done(`p${i}`, 'Water the plants', [['work_update', { task_id: `p${i}` }], ['imessage_send', { text: 'Water the plants' }], ['send_to_agent', { agent: 'main' }]]);
  }
  await runDistillationCycle();
  expect(sent).toHaveLength(0);
});

it('one title done in three different ways is no procedure', async () => {
  done('h0', 'Prepare the board handout', [['web_search'], ['file_write']]);
  done('h1', 'Prepare the board handout', [['email_search'], ['file_write']]);
  done('h2', 'Prepare the board handout', [['file_read'], ['exec', { argv: ['pdftk', 'old.pdf'] }]]);
  await runDistillationCycle();
  expect(sent).toHaveLength(0);
});

it('two commands that run different programs are different steps', async () => {
  for (const [i, program] of ['pandoc', 'pdftk', 'textutil'].entries()) {
    done(`c${i}`, 'Prepare the board handout', [['exec', { argv: [program] }], ['shell', { script: `${program} -v | cat` }]]);
  }
  await runDistillationCycle();
  expect(sent).toHaveLength(0);
});

it('the runs that went the same way are counted and shown, one that went another way is not', async () => {
  const usual: Step[] = [['file_read'], ['exec', { argv: ['join'] }], ['file_write']];
  done('i0', 'Compare supplier invoices', usual);
  done('i1', 'Compare supplier invoices', [...usual, ['file_list']]);
  done('i2', 'Compare supplier invoices', usual);
  done('i3', 'Compare supplier invoices', [['web_search'], ['send_message']]);
  await runDistillationCycle();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('completed 3x in the last 7 days (latest task id i2)');
  expect(sent[0]).toContain('- i0: file_read, exec join, file_write\n');
  expect(sent[0]).toContain('- i1: file_read, exec join, file_write, file_list\n');
  expect(sent[0]).not.toContain('- i3:');
});

it('a job done with one tool in several calls is a procedure', async () => {
  for (let i = 0; i < 3; i++) done(`b${i}`, 'Download the phone bill', [['browser', { action: 'click', ref: 'r1' }], ['browser', { action: 'click', ref: 'r2' }]]);
  await runDistillationCycle();
  expect(sent[0]).toContain('- b0: browser click\n');
});
