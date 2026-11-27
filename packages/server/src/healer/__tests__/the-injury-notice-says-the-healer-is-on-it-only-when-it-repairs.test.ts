// The main agent's injury notice says the Healer is also on it only in Active mode: in Monitor mode no Healer runs.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'injury-notice-test-'));
vi.stubEnv('DOJO_HOME', home);
const { getDb, closeDb } = await import('../../db/connection.js');
const { runMigrations } = await import('../../db/migrations.js');
const { clearPlatformConfigCache } = await import('../../config/platform.js');
const { getAgentRuntime } = await import('../../agent/runtime.js');

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT INTO agents (id, name, status) VALUES ('agent-main', 'main', 'idle'), ('agent-hurt', 'Helper', 'error')").run();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'agent-main')").run();
  clearPlatformConfigCache();
});

afterAll(() => {
  closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const noticeIn = async (mode: 'active' | 'monitor'): Promise<string> => {
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('healer_mode', ?)").run(mode);
  await getAgentRuntime().notifyPrimaryOfInjury('agent-hurt', 'provider failed', false);
  const row = getDb().prepare("SELECT content FROM messages WHERE agent_id = 'agent-main' ORDER BY seq DESC LIMIT 1").get() as { content: string };
  return row.content;
};

describe('the injury notice to the main agent', () => {
  it('says the Healer is also on it in Active mode', async () => {
    const notice = await noticeIn('active');
    expect(notice).toContain('Helper got injured');
    expect(notice).toContain("I'm also on it in parallel.");
  });

  it('makes no such claim in Monitor mode', async () => {
    const notice = await noticeIn('monitor');
    expect(notice).toContain('Helper got injured');
    expect(notice).not.toContain('on it in parallel');
  });
});
