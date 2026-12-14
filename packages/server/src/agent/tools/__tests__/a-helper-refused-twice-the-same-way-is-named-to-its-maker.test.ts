// A helper that meets the same refusal a second time is named to the agent that made it, once, by a notice that
// starts no turn. A third refusal adds nothing, another reason has its own count, the main agent is never counted.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { scratchDojo, MAIN, HELPER } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

// A null scope gives the helper the default scope: it reads only under /tmp.
const { run, blocked } = await scratchDojo('refused-twice', {}, null);
const { getDb } = await import('../../../db/connection.js');
const { forgetAccessGrants } = await import('../../access/read.js');
const { ENGINE_RIDER_INTENTS } = await import('../../v2/engine-riders.js');

const ENDED_MAKER = 'agent-ended-maker';
const ORPHAN = 'agent-orphan';
const TASKED = 'agent-tasked';
type Notice = { content: string; origin_intent: string | null };
/** The notices about a refused helper that this agent holds. */
const notices = (agentId: string): Notice[] => getDb().prepare(
  "SELECT content, origin_intent FROM messages WHERE agent_id = ? AND lane = 'events' AND content LIKE '%was refused%' ORDER BY seq",
).all(agentId) as Notice[];
/** One read outside the helper's folders: the engine refuses it. */
const refusedRead = async (agentId: string, file: string): Promise<void> => {
  expect(blocked(await run(agentId, 'file_read', { path: file }))).toBe(true);
};

beforeAll(() => {
  const add = getDb().prepare("INSERT INTO agents (id, name, status, config, classification, permissions, spawn_depth, created_by) VALUES (?, ?, ?, '{}', 'apprentice', NULL, 1, ?)");
  add.run(ENDED_MAKER, 'ended-maker', 'terminated', MAIN);
  add.run(ORPHAN, 'orphan', 'idle', ENDED_MAKER);
  add.run(TASKED, 'tasked', 'idle', MAIN);
});

describe('a helper refused twice the same way is named to its maker', () => {
  it('the second refusal for the same reason tells the maker once, and a third adds nothing', async () => {
    const before = notices(MAIN).length;
    await refusedRead(HELPER, '/etc/hosts');
    expect(notices(MAIN)).toHaveLength(before);
    await refusedRead(HELPER, '/etc/hosts');
    const told = notices(MAIN);
    expect(told).toHaveLength(before + 1);
    const notice = told[told.length - 1];
    expect(notice.content).toContain('Helper "helper"');
    expect(notice.content).toContain('was refused file_read twice for the same reason.');
    expect(notice.content).toContain("about the helper's own limits, not yours");
    expect(notice.content).toContain("the main agent can widen the helper's scope with update_agent");
    expect(notice.content).toContain('/etc/hosts');
    expect(notice.origin_intent).toBe('agent_notice');
    expect(ENGINE_RIDER_INTENTS as readonly string[]).toContain('agent_notice');
    await refusedRead(HELPER, '/etc/hosts');
    expect(notices(MAIN)).toHaveLength(before + 1);
  });

  it('a different reason starts its own count', async () => {
    const before = notices(MAIN).length;
    await refusedRead(HELPER, '/etc/shells');
    expect(notices(MAIN)).toHaveLength(before);
    await refusedRead(HELPER, '/etc/shells');
    const told = notices(MAIN);
    expect(told).toHaveLength(before + 1);
    expect(told[told.length - 1].content).toContain('/etc/shells');
  });

  it('a helper whose maker has ended is named to the main agent', async () => {
    const before = notices(MAIN).length;
    await refusedRead(ORPHAN, '/etc/hosts');
    await refusedRead(ORPHAN, '/etc/hosts');
    const told = notices(MAIN);
    expect(told).toHaveLength(before + 1);
    expect(told[told.length - 1].content).toContain('Helper "orphan"');
    expect(notices(ENDED_MAKER)).toHaveLength(0);
  });

  it('a refusal from before the helper\'s current task does not count toward the notice', async () => {
    const before = notices(MAIN).length;
    await refusedRead(TASKED, '/etc/paths');
    getDb().prepare("UPDATE audit_log SET created_at = datetime('now', '-1 hour') WHERE agent_id = ?").run(TASKED);
    const openedAt = Date.now();
    getDb().prepare(
      `INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, is_paused, opened_at, updated_at)
       VALUES (?, 'task', ?, 'owner', 'tracker', ?, 'claimed', 'task', 1, 0, 'Write the report', 0, ?, ?)`,
    ).run('w-tasked', TASKED, 'w-tasked', openedAt, openedAt);
    await refusedRead(TASKED, '/etc/paths');
    expect(notices(MAIN)).toHaveLength(before);
    await refusedRead(TASKED, '/etc/paths');
    expect(notices(MAIN)).toHaveLength(before + 1);
  });

  it('the main agent, refused twice by a deny entry the owner set, is named to nobody', async () => {
    const setDeny = (v: string | null): void => { getDb().prepare('UPDATE agents SET tools_policy = ? WHERE id = ?').run(v, MAIN); forgetAccessGrants(MAIN); };
    const all = (): number => (getDb().prepare("SELECT COUNT(*) AS n FROM messages WHERE content LIKE '%was refused%'").get() as { n: number }).n;
    const before = all();
    setDeny(JSON.stringify({ deny: ['file_list'] }));
    try {
      for (let i = 0; i < 2; i++) expect(blocked(await run(MAIN, 'file_list', { path: '/tmp' }))).toBe(true);
    } finally { setDeny(null); }
    expect(all()).toBe(before);
  });
});
