// An agent finds a saved technique by a few words, in one call, with and without the embedding service.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';

const env = vi.hoisted(() => ({ db: null as unknown, meaning: [] as string[] | null }));
vi.mock('../../db/connection.js', () => ({ getDb: () => env.db, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../memory/vector-search.js', () => ({
  vectorSearch: async () => {
    if (!env.meaning) throw new Error('embedding service unavailable');
    return env.meaning.map((sourceId, i) => ({ sourceId, similarity: 0.6 - i / 100 }));
  },
}));

import { runMigrations } from '../../db/migrations.js';
import { techniquesRouter } from '../../gateway/routes/techniques.js';
import { techniqueHandlers } from '../../agent/tools/cat/techniques.js';
import { toolDefinitions } from '../../agent/tools/definitions.js';
import { repairArgTypes } from '../../agent/tools/validate-args.js';
import { ABSENT, QUERIES, TARGETS, filler } from './an-invented-technique-library.js';

const db = (): Database.Database => env.db as Database.Database;
const add = (rows: Array<[string, string, string, string[]]>): void => {
  const s = db().prepare("INSERT INTO techniques (id,name,description,state,tags,directory_path,enabled) VALUES (?,?,?,'published',?,'/example',1)");
  for (const [id, name, d, tags] of rows) s.run(id, name, d, JSON.stringify(tags));
};
const definition = toolDefinitions.find((d) => d.name === 'list_techniques');
const list = async (args: Record<string, unknown>): Promise<string> =>
  (await techniqueHandlers.list_techniques!({ agentId: 'primary', args: repairArgTypes(definition, args) } as never) as { content: string }).content;
const dashboard = async (search: string): Promise<string[]> =>
  ((await (await techniquesRouter.request(`/?search=${encodeURIComponent(search)}`)).json()) as { data: Array<{ id: string }> }).data.map((t) => t.id);
const rows = (text: string): string[] => text.split('\n').filter((l) => l.startsWith('- '));

beforeEach(() => {
  env.meaning = null;
  env.db = new Database(':memory:');
  runMigrations(db());
  db().prepare("INSERT INTO agents (id,name,status,classification,created_by) VALUES ('primary','primary','idle','sensei','system')").run();
  add([...TARGETS, ...filler(990)]);
});

describe('a saved technique is found by a few words, among a thousand', () => {
  it.each(QUERIES.filter(([, , kind]) => kind !== 'other words'))('%s by "%s"', async (id, query) => {
    expect(rows(await list({ query }))[0]).toContain(`(${id})`);
  });

  it.each(ABSENT)('nothing for "%s", and it says so', async (query) => {
    expect(await list({ query })).toMatch(/^No technique matches/);
  });

  it('two near-identical ones are shown together, with what tells them apart', async () => {
    const out = await list({ query: 'count form submissions' });
    expect(out).toContain('refunds left out');
    expect(out).toContain('refunds included');
  });

  it.each(['inv', 'invo', 'invoice', 'supplier inv'])('the start of a word is enough, for the agent and in the dashboard: "%s"', async (typed) => {
    expect(rows(await list({ query: typed }))[0]).toContain('(supplier-invoices)');
    expect((await dashboard(typed))[0]).toBe('supplier-invoices');
  });

  it('ten at a time, the next page without a repeat, its number sent as text too', async () => {
    const one = await list({ query: 'garden list' });
    const two = await list({ query: 'garden list', offset: '10' });
    expect(rows(one)).toHaveLength(10);
    expect(one).toContain('offset=10');
    expect(rows(two)).toHaveLength(10);
    expect(rows(two).filter((r) => rows(one).includes(r))).toEqual([]);
  });

  it('adds matches by meaning behind the matches by words, each once, five at most', async () => {
    env.meaning = ['holiday-planner', ...TARGETS.map(([id]) => id).filter((id) => id !== 'holiday-planner')];
    const out = rows(await list({ query: 'vacation' }));
    expect(out).toHaveLength(5);
    expect(out[0]).toContain('(holiday-planner)');
    env.meaning = ['daily-brief'];
    expect(rows(await list({ query: 'daily-brief' }))).toHaveLength(1);
  });

  it("the dashboard's search is the same one", async () => {
    expect((await dashboard('overdue customers'))[0]).toBe('chase-late-payments');
  });
});
