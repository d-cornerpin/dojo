// The Techniques page's facts: a technique whose tasks mostly went badly, or that lies unused, is named with the reason;
// the draft under review names the techniques for nearly the same job. Nothing changes by itself.
import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
import { runMigrations } from '../../db/migrations.js';
import { techniquesRouter } from '../../gateway/routes/techniques.js';
import { embeddingModelKey } from '../../memory/embedding-model.js';

const DAY = 86400000, NOW = Date.now();
const at = (days: number) => new Date(NOW - days * DAY).toISOString().slice(0, 19).replace('T', ' ');
let turn = 0;

function technique(id: string, o: { state?: string; pinned?: number; enabled?: number; usedDaysAgo?: number; publishedDaysAgo?: number } = {}): void {
  const published = at(o.publishedDaysAgo ?? 1);
  mockDb.current!.prepare(`INSERT INTO techniques (id, name, state, enabled, pinned, directory_path, last_used_at, published_at, created_at)
    VALUES (?, ?, ?, ?, ?, '/nowhere', ?, ?, ?)`)
    .run(id, id, o.state ?? 'published', o.enabled ?? 1, o.pinned ?? 0, o.usedDaysAgo === undefined ? null : at(o.usedDaysAgo), published, published);
}

/** One turn that used the technique and, unless it was only chat, worked a task that ended this way. */
function used(id: string, went: 'well' | 'rejected' | 'failed' | 'wroteAgain' | 'chat', daysAgo = 0): void {
  const db = mockDb.current!, n = ++turn, task = `task-${n}`, when = NOW - daysAgo * DAY;
  db.prepare("INSERT INTO technique_usage (id, technique_id, agent_id, turn_number, used_at) VALUES (?, ?, 'a', ?, ?)").run(`u-${n}`, id, n, at(daysAgo));
  if (went === 'chat') return;
  db.prepare("INSERT INTO deliveries (id, agent_id, tool, channel, outcome) VALUES (?, 'a', 'send_message', 'chat', 'delivered')").run(`d-${n}`);
  db.prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at, closed_at, result_delivery_id)
    VALUES (?, 'task', 'a', 'agent', 'tracker', 'r', ?, 'FYI', 0, 0, ?, ?, ?, ?, ?)`).run(task, went === 'failed' ? 'failed' : 'done', task, when, when, when, `d-${n}`);
  const event = db.prepare("INSERT INTO work_events (work_id, kind, actor, payload, created_at) VALUES (?, ?, 'engine', ?, ?)");
  event.run(task, 'claim_turn', JSON.stringify({ turn_number: n, agent_id: 'a' }), when);
  if (went === 'rejected') event.run(task, 'decided', JSON.stringify({ verdict: 'send_back' }), when);
  if (went === 'wroteAgain') {
    db.prepare("INSERT INTO messages (id, agent_id, role, content, channel, lane) VALUES (?, 'a', 'user', 'and add the totals', 'chat', 'owner')").run(`m-${n}`);
    event.run(task, 'audit', JSON.stringify({ entry_kind: 'newer_instruction', reason: `m-${n}` }), when);
  }
}

const get = async <T>(path: string): Promise<T> => (await (await techniquesRouter.request(path)).json() as { data: T }).data;
const attention = () => get<Record<string, string>>('/attention');

beforeEach(() => {
  turn = 0; mockDb.current = new Database(':memory:'); runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name) VALUES ('a', 'Worker')").run();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

it('names a technique whose tasks mostly went badly, and one that lies unused, and changes neither', async () => {
  technique('bad', { usedDaysAgo: 0 });
  for (const went of ['rejected', 'rejected', 'failed', 'well', 'chat'] as const) used('bad', went);
  technique('old', { usedDaysAgo: 120, publishedDaysAgo: 200 });
  technique('never', { publishedDaysAgo: 91 });
  const before = mockDb.current!.prepare('SELECT * FROM techniques ORDER BY id').all();
  expect(await attention()).toEqual({
    bad: 'Used in 4 tasks in 90 days; 3 of them went badly.',
    old: 'Not used for 120 days.',
    never: 'Not used for 91 days.',
  });
  expect(mockDb.current!.prepare('SELECT * FROM techniques ORDER BY id').all()).toEqual(before);
});

it('leaves out one that mostly works, one with little to go on, and what the owner pinned, switched off or never published', async () => {
  technique('good', { usedDaysAgo: 0 });
  for (const w of ['rejected', 'rejected', 'rejected', 'well', 'well', 'well'] as const) used('good', w);
  technique('thin', { usedDaysAgo: 0 });
  for (const w of ['failed', 'failed'] as const) used('thin', w);
  technique('followUps', { usedDaysAgo: 0 });
  for (let i = 0; i < 4; i++) used('followUps', 'wroteAgain');
  technique('longAgo', { usedDaysAgo: 0 });
  for (let i = 0; i < 4; i++) used('longAgo', 'failed', 100);
  technique('onceInAJobOfThreeTasks', { usedDaysAgo: 0 });
  const first = turn + 1;
  for (let i = 0; i < 3; i++) used('onceInAJobOfThreeTasks', 'failed');
  mockDb.current!.prepare("UPDATE work_events SET payload = json_set(payload, '$.turn_number', ?) WHERE work_id IN (?, ?)")
    .run(first, `task-${first + 1}`, `task-${first + 2}`);
  technique('publishedAgain', { usedDaysAgo: 200, publishedDaysAgo: 2 });
  technique('pinned', { pinned: 1, publishedDaysAgo: 300 });
  for (let i = 0; i < 4; i++) used('pinned', 'failed');
  technique('off', { enabled: 0, publishedDaysAgo: 300 });
  technique('draft', { state: 'draft', publishedDaysAgo: 300 });
  technique('badAsADraft', { usedDaysAgo: 0 });
  for (let i = 0; i < 4; i++) used('badAsADraft', 'failed', 3);   // before it was published, a day ago
  expect(await attention()).toEqual({});
});

it('names the techniques for nearly the same job on a draft under review', async () => {
  const rows: Array<[string, number[], string]> = [['new', [1, 0, 0], 'draft'], ['near', [0.9, 0.4, 0], 'published'],
    ['nearer', [1, 0.1, 0], 'archived'], ['other', [0, 0, 1], 'published']];
  for (const [id, vector, state] of rows) {
    technique(id, { state });
    mockDb.current!.prepare(`INSERT INTO embeddings (id, source_type, source_id, content_preview, embedding, dimensions, embedding_model, created_at)
      VALUES (?, 'technique', ?, '', ?, 3, ?, datetime('now'))`).run(`e-${id}`, id, Buffer.from(new Float32Array(vector).buffer), embeddingModelKey());
  }
  expect((await get<{ sameJob: unknown }>('/new')).sameJob).toEqual([
    { id: 'nearer', name: 'nearer', state: 'archived' },
    { id: 'near', name: 'near', state: 'published' },
  ]);
  expect(await get<object>('/near')).not.toHaveProperty('sameJob');
});
