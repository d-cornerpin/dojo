// A shared file's link opens from any device only while there is an outside address: the tunnel's URL
// when one is running, else a link that opens on this Mac. Both come from the one outside-address reader.

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

const outside = vi.hoisted(() => ({ base: null as string | null }));
vi.mock('../tunnel.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), outsideBase: () => outside.base }));

const MAIN = 'agent-main';
const home = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'outside-base-'));
vi.stubEnv('DOJO_HOME', home);

const socket = await import('../../gateway/ws.js');
const connection = await import('../../db/connection.js');
const migrations = await import('../../db/migrations.js');
const platform = await import('../../config/platform.js');
const { executeTool, toolResultOf } = await import('../../agent/tools/index.js');
const { twilioRouter } = await import('../../gateway/routes/twilio.js');

const file = path.join(home, 'reports', 'summary.txt');

beforeAll(() => {
  migrations.runMigrations();
  const db = connection.getDb();
  db.prepare("INSERT INTO agents (id, name, status, config, classification, permissions) VALUES (?, 'main', 'idle', '{}', 'sensei', NULL)").run(MAIN);
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?)").run(MAIN);
  platform.clearPlatformConfigCache();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'the summary');
});

afterAll(() => {
  connection.closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('the outside address is read in one place', () => {
  it('while a tunnel runs, the link opens at the tunnel address', async () => {
    expect(vi.isMockFunction(socket.broadcast)).toBe(true);
    outside.base = 'https://dojo.example.com';
    const r = toolResultOf(await executeTool(MAIN, { id: 'call-share', name: 'share_file', arguments: { path: file } }));
    expect(r.isError).toBe(false);
    expect(r.content).toContain('https://dojo.example.com/api/upload/download/');
  });

  it('with no tunnel, the link is the form that opens on this Mac', async () => {
    outside.base = null;
    const r = toolResultOf(await executeTool(MAIN, { id: 'call-share', name: 'share_file', arguments: { path: file } }));
    expect(r.isError).toBe(false);
    expect(r.content).toContain('http://localhost:');
  });

  it('with a tunnel, the phone service webhook address is the tunnel address', async () => {
    outside.base = 'https://dojo.example.com';
    const res = await twilioRouter.request('/config');
    const body = await res.json() as { data: { webhooks: { voice: string } | null } };
    expect(body.data.webhooks?.voice).toBe('https://dojo.example.com/api/twilio/webhook/voice');
  });

  it('with no tunnel, the webhook setup says why', async () => {
    outside.base = null;
    const res = await twilioRouter.request('/config');
    const body = await res.json() as { data: { webhooks: unknown; webhookError: string | null } };
    expect(body.data.webhooks).toBeNull();
    expect(body.data.webhookError).toContain('No active Cloudflare tunnel');
  });
});
