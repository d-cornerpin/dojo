// An agent the owner named "Primary" or "PM" has that word as its id and is served under it;
// for any other id the word still stands for the configured agent.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import bcrypt from 'bcrypt';

const hash = bcrypt.hashSync('a-test-password', 4);
vi.mock('../../config/loader.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getJwtSecret: () => 'test-secret-for-aliases',
  getDashboardPasswordHash: () => hash,
}));

const { createServer } = await import('../server.js');
const { getDb } = await import('../../db/connection.js');
const { runMigrations } = await import('../../db/migrations.js');
const { setPlatformConfig } = await import('../../config/platform.js');
runMigrations();
const app = createServer().app;

const addAgent = (id: string) => getDb().prepare("INSERT INTO agents (id, name, status) VALUES (?, ?, 'idle')").run(id, id);

async function read(path: string): Promise<Response> {
  const login = await app.request('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'a-test-password' }),
  });
  const cookie = login.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
  return app.request(path, { headers: { Cookie: cookie } });
}

beforeEach(() => {
  getDb().prepare('DELETE FROM agents').run();
  setPlatformConfig('primary_agent_id', 'primary');
  setPlatformConfig('pm_agent_id', 'pm');
});

describe('an agent named with an alias', () => {
  it('serves the main agent whose id is primary', async () => {
    addAgent('primary');
    const res = await read('/api/agents/primary');
    expect(res.status).toBe(200);
    expect((await res.json() as { data: { id: string } }).data.id).toBe('primary');
  });

  it('serves the main agent whose id is pm while the project manager has another id', async () => {
    addAgent('pm');
    setPlatformConfig('primary_agent_id', 'pm');
    setPlatformConfig('pm_agent_id', 'overseer');
    const res = await read('/api/agents/pm');
    expect(res.status).toBe(200);
    expect((await res.json() as { data: { id: string } }).data.id).toBe('pm');
  });

  it('still sends the alias to the configured agent', async () => {
    addAgent('kit');
    setPlatformConfig('primary_agent_id', 'kit');
    const res = await read('/api/agents/primary');
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('/api/agents/kit');
  });

  it('refuses when there is no agent at all', async () => {
    expect((await read('/api/agents/primary')).status).toBe(404);
  });
});
