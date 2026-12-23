// A setup that was interrupted is run again over what exists: the main agent is renamed, never replaced, its
// messages stay, and the owner's rules stay through a new style. Entry: the real login and setup routes behind
// the real auth, on a migrated database, restarted after each wizard step.

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';

const fixtureHome = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'setup-again-home-'));
process.env.DOJO_HOME = fixtureHome;

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:',
}));
vi.mock('../ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../services/after-setup.js', () => ({ startAfterSetup: async () => {} }));
vi.mock('../../vault/first-run-profile.js', () => ({ runFirstRunProfileBootstrap: async () => {} }));

let app: Hono;
let token: string;

const post = async (route: string, body: unknown): Promise<number> => (await app.request(route, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
})).status;

/** A server process started now over what is on disk, and the owner signing in to it. */
async function restart(): Promise<void> {
  vi.resetModules();
  const { authMiddleware } = await import('../middleware/auth.js');
  app = new Hono();
  app.use('/api/*', authMiddleware);
  app.route('/api/auth', (await import('../routes/auth.js')).authRouter);
  app.route('/api/setup', (await import('../routes/setup.js')).setupRouter);
  app.route('/api/setup', (await import('../routes/setup-deps.js')).setupDepsRouter);
  app.route('/api/config', (await import('../routes/identity.js')).identityRouter);
  token = '';
  const login = await app.request('/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'example-password' }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
}

const provision = (name: string) => post('/api/setup/provision-agent', { id: name.toLowerCase(), name, primary: true });
const identity = (communicationStyle: string, rules: string) =>
  post('/api/config/identity/generate', { communicationStyle, rules, restyle: true });
const agents = () => mockDb.current!.prepare('SELECT id, name FROM agents').all();
const messages = () => mockDb.current!.prepare('SELECT agent_id FROM messages').all();
const soul = () => fs.readFileSync(path.join(fixtureHome, '.dojo', 'prompts', 'SOUL.md'), 'utf-8');

beforeEach(async () => {
  fs.rmSync(path.join(fixtureHome, '.dojo'), { recursive: true, force: true });
  mockDb.current = new Database(':memory:');
  mockDb.current.pragma('foreign_keys = ON');
  vi.resetModules();
  (await import('../../db/migrations.js')).runMigrations();
  await restart();
});
afterAll(() => { fs.rmSync(fixtureHome, { recursive: true, force: true }); });

// 'Primary' derives the id a fresh box already points at.
describe.each(['Alpha', 'Primary'])('setup run again after a restart, main agent first named %s', (first) => {
  it('keeps the one agent, its messages and the rules', async () => {
    await restart(); // after the password step
    expect(await provision(first)).toBe(200);
    mockDb.current!.prepare("INSERT INTO messages (id, agent_id, role, content) VALUES ('m1', ?, 'user', 'hello')")
      .run(first.toLowerCase());
    await restart(); // after the agent step
    expect(await identity('casual', 'Never book travel.')).toBe(200);
    await restart(); // after the identity step
    expect(await provision('Beta')).toBe(200);
    expect(await identity('formal', '')).toBe(200);

    expect(agents()).toEqual([{ id: first.toLowerCase(), name: 'Beta' }]);
    expect(messages()).toEqual([{ agent_id: first.toLowerCase() }]);
    expect(soul()).toContain('Never book travel.');
    expect(soul()).toContain('Be professional and precise.');
    expect(await post('/api/setup/complete', {})).toBe(200);
  }, 60_000);
});
