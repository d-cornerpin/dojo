// A page that has not loaded the agent list yet asks under the word "primary": the inter-agent, files,
// upload, access and budget routes are sent on to the configured agent like the chat.

import { describe, it, expect, vi } from 'vitest';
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

describe('the primary alias', () => {
  it('answers the chat page\'s first requests', async () => {
    getDb().prepare("INSERT INTO agents (id, name, status) VALUES ('kit', 'kit', 'idle')").run();
    setPlatformConfig('primary_agent_id', 'kit');
    const login = await app.request('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'a-test-password' }),
    });
    const Cookie = login.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
    for (const path of ['/api/interagent/primary/answer-threads', '/api/interagent/primary', '/api/files/primary',
      '/api/upload/primary', '/api/upload/start/primary', '/api/upload/chunk/primary/u1/0', '/api/upload/finish/primary/u1',
      '/api/access/try/primary', '/api/costs/budget/agent/primary']) {
      const res = await app.request(path, { headers: { Cookie } });
      expect(res.headers.get('location')).toBe(path.replace('primary', 'kit'));
    }
  });
});
