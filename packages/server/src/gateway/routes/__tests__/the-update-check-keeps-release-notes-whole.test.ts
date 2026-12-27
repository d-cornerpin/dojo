// The update check carries the release notes whole, for the update screen and for the agent's check_for_update.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'update-notes-'));
vi.stubEnv('DOJO_HOME', home);
const connection = await import('../../../db/connection.js');
const migrations = await import('../../../db/migrations.js');
const { updateRouter } = await import('../update.js');
const { executeTool, toolResultOf } = await import('../../../agent/tools/index.js');

const BODY = `## Notes\n${'x'.repeat(7990)}\nEND`;

beforeAll(() => {
  migrations.runMigrations();
  connection.getDb().prepare("INSERT INTO agents (id, name, status, config, classification) VALUES ('a1', 'main', 'idle', '{}', 'sensei')").run();
  connection.getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', 'a1')").run();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    tag_name: 'v999.0.0', name: 'Big', published_at: '2026-01-01T00:00:00Z', body: BODY, assets: [],
  }), { status: 200 })));
});

afterAll(() => {
  vi.unstubAllGlobals();
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('the update check keeps release notes whole', () => {
  it('the check route and the agent tool both give every character', async () => {
    const res = await updateRouter.request('/check');
    const json = await res.json() as { data: { releaseNotes: string } };
    expect(json.data.releaseNotes).toBe(BODY);

    const out = toolResultOf(await executeTool('a1', { id: 'c', name: 'check_for_update', arguments: {} }));
    expect(out.content).toContain(BODY);
  });
});
