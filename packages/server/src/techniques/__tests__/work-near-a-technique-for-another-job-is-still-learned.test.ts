// Repeated work is held back only when a saved technique is for the same job, and the Techniques page then says so.
import { it, expect, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));
vi.mock('../../agent/agent-notice.js', () => ({ postAgentNotice: () => {} }));
// The closeness the product's own embedding model gave these titles and goals beside the owner's two techniques.
vi.mock('../../memory/vector-search.js', () => ({
  vectorSearchMany: async () => [{}],
  vectorSearch: async (query: string) => (query.startsWith('Compare supplier invoices')
    ? [{ sourceId: 'monthly-invoices', similarity: 0.58 }] : [{ sourceId: 'meeting-minutes', similarity: 0.83 }]),
}));

const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
await scratchDojo('near-another-job');
const { getDb } = await import('../../db/connection.js');
const { techniquesRouter } = await import('../../gateway/routes/techniques.js');
const { runDistillationCycle } = await import('../distillation.js');
const { tookSteps } = await import('./the-steps-of-a-finished-task.js');

it('sends the invoices beside "Monthly invoices", and not the minutes that "Meeting minutes" covers', async () => {
  const db = getDb(), at = Date.now();
  db.prepare("INSERT INTO agents (id, name, status, config, classification, created_by) VALUES ('trainer-1', 'trainer', 'idle', '{}', 'sensei', ?)").run(MAIN);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('trainer_agent_id', 'trainer-1')").run();
  (await import('../../config/platform.js')).clearPlatformConfigCache();
  for (const [id, name] of [['monthly-invoices', 'Monthly invoices'], ['meeting-minutes', 'Meeting minutes']]) {
    db.prepare("INSERT INTO techniques (id, name, state, directory_path) VALUES (?, ?, 'published', '/nowhere')").run(id, name);
  }
  for (const title of ['Compare supplier invoices', 'Minutes of the Tuesday meeting']) for (let i = 0; i < 3; i++) {
    const id = `${title}-${i}`;
    db.prepare("INSERT INTO deliveries (id, agent_id, tool, channel, outcome) VALUES (?, ?, 'send_message', 'chat', 'delivered')").run(`del-${id}`, MAIN);
    db.prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at, closed_at, result_delivery_id)
       VALUES (?, 'task', ?, 'schedule', 'legacy', 'legacy', 'done', 'FYI', 0, 0, ?, ?, ?, ?, ?)`).run(id, MAIN, title, at, at, at, `del-${id}`);
    tookSteps(db, id, MAIN);
  }
  await runDistillationCycle();
  const batch = db.prepare("SELECT content FROM messages WHERE agent_id = 'trainer-1' AND source_agent_id = 'system'").pluck().get();
  expect(batch).toContain('1. "Compare supplier invoices", completed 3x');
  expect(batch).not.toContain('Minutes of the Tuesday meeting');
  const { data } = await (await techniquesRouter.request('/attention')).json() as { data: Record<string, string> };
  expect(data).toEqual({ 'meeting-minutes': expect.stringMatching(/^3 finished jobs looked like this technique and were not drafted: "Minutes of the Tuesday meeting"\./) });
});
