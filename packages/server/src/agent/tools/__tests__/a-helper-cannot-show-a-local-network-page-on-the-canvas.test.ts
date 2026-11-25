// A helper's canvas takes only public web addresses, the same check its page snapshots run; the main agent may
// show a page on this Mac or the home network.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const MAIN = 'agent-main';
const HELPER = 'agent-helper';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'canvas-lan-'));
vi.stubEnv('DOJO_HOME', home);

const connection = await import('../../../db/connection.js');
const migrations = await import('../../../db/migrations.js');
const platform = await import('../../../config/platform.js');
const { executeTool, toolResultOf } = await import('../index.js');

beforeAll(() => {
  migrations.runMigrations();
  const db = connection.getDb();
  db.prepare("INSERT INTO agents (id, name, status, config, classification, permissions) VALUES (?, 'main', 'idle', '{}', 'sensei', NULL)").run(MAIN);
  db.prepare("INSERT INTO agents (id, name, status, config, classification, permissions, parent_agent) VALUES (?, 'helper', 'idle', '{}', 'apprentice', NULL, ?)").run(HELPER, MAIN);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  platform.clearPlatformConfigCache();
});

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const render = async (agent: string, url: string) => toolResultOf(await executeTool(agent, { id: `call-${agent}-${url}`, name: 'canvas_render', arguments: { url } }));

describe('a helper cannot show a local network page on the canvas', () => {
  it('a helper is refused a home-network or loopback address', async () => {
    for (const url of ['http://192.168.1.20/admin', 'http://127.0.0.1:3001/api/health']) {
      const r = await render(HELPER, url);
      expect(r.isError, url).toBe(true);
      expect(r.content, url).not.toContain('Canvas opened');
    }
  });

  it('the main agent may show one', async () => {
    const r = await render(MAIN, 'http://192.168.1.20/admin');
    expect(r.isError).toBe(false);
    expect(r.content).toContain('Canvas opened');
  });
});
