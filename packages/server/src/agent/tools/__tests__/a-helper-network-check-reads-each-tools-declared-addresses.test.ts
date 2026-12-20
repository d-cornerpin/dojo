// A helper's network setting is asked for every address a tool declares it reaches, every value of every such
// argument, not only for the web tools; the main agent is never stopped by it.

import { describe, it, expect, vi, beforeAll } from 'vitest';
import { scratchDojo, MAIN, HELPER } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../memory/embeddings.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), refreshEmbedding: vi.fn() }));

const scope = (network_domains: unknown) => ({ file_read: ['~/work/**'], file_write: ['~/work/**'], exec_allow: [], exec_deny: [], network_domains, max_processes: 1, can_spawn_agents: false, can_assign_permissions: false, system_control: [] });
const { run, blocked } = await scratchDojo('net-declared', {}, scope('none'));
const { getDb } = await import('../../../db/connection.js');
const { clearPlatformConfigCache } = await import('../../../config/platform.js');
const { toolResultOf } = await import('../index.js');

const NARROW = 'agent-narrow';
beforeAll(() => {
  getDb().prepare("INSERT INTO agents (id, name, status, config, classification, permissions, spawn_depth, created_by) VALUES (?, 'narrow', 'idle', '{}', 'apprentice', ?, 1, ?)")
    .run(NARROW, JSON.stringify(scope(['example.com'])), MAIN);
});

/** Save a technique as `agent`, made the Trainer first so the tool's own trainer check lets it through. */
const save = async (agent: string, name: string, urls: string[]) => {
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('trainer_agent_id', ?)").run(agent);
  clearPlatformConfigCache();
  return run(agent, 'save_technique', {
    name, display_name: name, description: 'd', instructions: `# ${name}\nStep one.`,
    dependencies: { repos: urls.map((url) => ({ url })) },
  });
};
const saved = (name: string) => !!getDb().prepare('SELECT 1 FROM techniques WHERE name = ?').get(name);
const deniedTargets = (agent: string) => (getDb().prepare("SELECT target FROM audit_log WHERE agent_id = ? AND result = 'denied'").all(agent) as { target: string }[]).map((r) => r.target);

describe("a helper's network check reads each tool's declared addresses", () => {
  it('a helper with no network is refused a technique whose repo it would reach, and nothing is saved', async () => {
    expect(blocked(await save(HELPER, 'no-net', ['https://example.com/x.git']))).toBe(true);
    expect(deniedTargets(HELPER).some((t) => t.includes('https://example.com/x.git'))).toBe(true);
    expect(saved('no-net')).toBe(false);
  });

  it('the second address of the list is asked too', async () => {
    const r = await save(NARROW, 'second-url', ['https://example.com/x.git', 'https://other.example.org/y.git']);
    expect(blocked(r)).toBe(true);
    expect(toolResultOf(r).content).toContain('other.example.org');
    expect(saved('second-url')).toBe(false);
  });

  it("the main agent's same call is not refused by a network check", async () => {
    const r = await save(MAIN, 'main-net', ['https://example.com/x.git']);
    expect(blocked(r)).toBe(false);
    expect(saved('main-net')).toBe(true);
  });

  it("a helper's web_fetch is refused as before", async () => {
    expect(blocked(await run(HELPER, 'web_fetch', { url: 'https://example.com/' }))).toBe(true);
  });
});
