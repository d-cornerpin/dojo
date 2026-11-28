// A helper may change folder before a command on its list: cd runs no program, so the list is asked
// only of what the line runs. Verdicts of the shell door on strings only: nothing is executed.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const MAIN = 'agent-main';
const HEALER = 'agent-healer';
const HELPER = 'agent-helper';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'helper-cd-test-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../../db/connection.js');
const migrations = await import('../../../db/migrations.js');
const platform = await import('../../../config/platform.js');
const brokers = await import('../index.js');

beforeAll(() => {
  migrations.runMigrations();
  const db = connection.getDb();
  const add = db.prepare("INSERT INTO agents (id, name, status, config, classification, permissions) VALUES (?, ?, 'idle', '{}', ?, ?)");
  add.run(MAIN, 'main', 'sensei', null);
  add.run(HEALER, 'healer', 'sensei', JSON.stringify({ exec_allow: ['*'], exec_deny: [], file_read: '*', file_write: '*', network_domains: '*', max_processes: 5, can_spawn_agents: false, can_assign_permissions: false, system_control: [] }));
  add.run(HELPER, 'helper', 'apprentice', null);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?), ('healer_agent_id', ?)").run(MAIN, HEALER);
  platform.clearPlatformConfigCache();
});
afterAll(() => { connection.closeDb(); vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

const shell = async (who: string, line: string) => brokers.authorizeExecShapedCall(brokers.grantFor(who), 'shell', line);

describe('a helper may cd before a listed command', () => {
  it('cd then a command on its list is allowed', async () => {
    expect((await shell(HELPER, 'cd /tmp && ls')).allowed).toBe(true);
  });

  it('cd then a command not on its list is refused, naming that command', async () => {
    const v = await shell(HELPER, 'cd /tmp && curl x');
    expect(v.allowed).toBe(false);
    expect(v.reason).toContain('"curl"');
  });

  it('a program run inside the cd argument is still checked against the list', async () => {
    for (const line of ['cd $(curl x) && ls', 'cd `curl x` && ls']) {
      const v = await shell(HELPER, line);
      expect(v.allowed, line).toBe(false);
      expect(v.reason, line).toContain('"curl"');
    }
  });

  it('a cd into the Dojo folder still meets the hidden-file check', async () => {
    const v = await shell(HELPER, 'cd ~/.dojo && cat secrets.yaml');
    expect(v.allowed).toBe(false);
    expect(v.rule).toBe('exec-sensitive-read');
  });

  it('a line that is only cd is allowed', async () => {
    expect((await shell(HELPER, 'cd x')).allowed).toBe(true);
  });

  it('the main agent is unchanged', async () => {
    expect((await shell(MAIN, 'cd ~/.dojo && ls')).allowed).toBe(true);
    expect((await shell(MAIN, 'cd /tmp && curl x')).allowed).toBe(true);
  });

  it("the Healer's cd into the Dojo folder before a look stays refused", async () => {
    const v = await shell(HEALER, 'cd ~/.dojo && ls');
    expect(v.allowed).toBe(false);
    expect(v.rule).toBe('dojo-db-shell-shape');
  });
});
