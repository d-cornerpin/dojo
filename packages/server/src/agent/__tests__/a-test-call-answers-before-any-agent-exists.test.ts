// The setup wizard tests a newly added model before any agent row exists. The test call answers anyway:
// its audit row is simply not written when there is no agent row to name.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import realOs from 'node:os';
import path from 'node:path';

vi.mock('../../home.js', async () => {
  const p = await import('node:path');
  const o = await import('node:os');
  const dir = p.join((process.env.DOJO_TEST_HOME_ROOT || o.tmpdir()), 'dojo-test-call-before-agent');
  return { homeDir: (): string => dir, dojoDir: (...segs: string[]): string => p.join(dir, '.dojo', ...segs) };
});
const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { clearSecretsCache } from '../../config/loader.js';
import { getPrimaryAgentId } from '../../config/platform.js';
import { clearClientCache } from '../model.js';
import { probeByCall } from '../../services/capabilities.js';

const db = (): Database.Database => mockDb.current!;

// The provider's whole HTTP answer: one finished stream whose text is READY.
const readyStream = (): string => {
  const frame = (delta: unknown, finish: string | null): string => 'data: ' + JSON.stringify({
    id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 0, model: 'plain-model',
    choices: [{ index: 0, delta, finish_reason: finish }],
  }) + '\n\n';
  return frame({ role: 'assistant', content: 'READY' }, null) + frame({}, 'stop') + 'data: [DONE]\n\n';
};

beforeEach(() => {
  fs.rmSync(path.join(process.env.DOJO_TEST_HOME_ROOT || realOs.tmpdir(), 'dojo-test-call-before-agent'), { recursive: true, force: true });
  clearSecretsCache();
  clearClientCache();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(readyStream(), { status: 200, headers: { 'content-type': 'text/event-stream' } })));
  mockDb.current = new Database(':memory:');
  db().pragma('foreign_keys = ON');
  runMigrations();
  db().prepare("INSERT INTO providers (id, name, type, base_url, auth_type) VALUES ('plain', 'Plain', 'openai-compatible', 'http://127.0.0.1:1/v1', 'none')").run();
  db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled)
    VALUES ('m-plain', 'plain', 'Plain Model', 'plain-model', '[]', 1)`).run();
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

describe('the test call on a fresh Dojo answers although no agent row exists yet', () => {
  it('the probe answers with text or tools, and the model row survives', async () => {
    expect(db().prepare('SELECT COUNT(*) AS n FROM agents').get()).toEqual({ n: 0 });
    expect(['text', 'tools']).toContain(await probeByCall('m-plain'));
    expect(db().prepare('SELECT id FROM models WHERE id = ?').get('m-plain')).toEqual({ id: 'm-plain' });
  });

  it('with the agent row present, the same call still writes its audit row', async () => {
    db().prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Main', 'idle')").run(getPrimaryAgentId());
    expect(['text', 'tools']).toContain(await probeByCall('m-plain'));
    expect(db().prepare("SELECT agent_id FROM audit_log WHERE action_type = 'model_call' AND result = 'success'").get())
      .toEqual({ agent_id: getPrimaryAgentId() });
  });
});
