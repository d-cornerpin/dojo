// EVERY SYSTEM URL KEEPS ITS PATH.
//
// The /system routes live on servicesRouter, mounted at /api/system; /health and /og-preview
// stay on systemRouter, mounted at /api. The mount spells the URL, so moving a route between
// the two routers must not change any path a client calls.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Hono } from 'hono';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-system-route-paths', 'dojo.db'),
  };
});
vi.mock('../../ws.js', () => ({
  broadcast: vi.fn(),
  stampPersistedRow: (e: unknown) => e,
}));

const { getGmailWatcherStatus, getOutlookWatcherStatus, getTeamsWatcherStatus } = vi.hoisted(() => ({
  getGmailWatcherStatus: vi.fn(),
  getOutlookWatcherStatus: vi.fn(),
  getTeamsWatcherStatus: vi.fn(),
}));
vi.mock('../../../services/gmail-watcher.js', () => ({ getGmailWatcherStatus }));
vi.mock('../../../services/outlook-watcher.js', () => ({ getOutlookWatcherStatus }));
vi.mock('../../../services/teams-watcher.js', () => ({ getTeamsWatcherStatus }));

import { runMigrations } from '../../../db/migrations.js';
import { servicesRouter } from '../services.js';
import { systemRouter } from '../system.js';

// Mounted exactly as gateway/server.ts does.
const app = new Hono();
app.route('/api/system', servicesRouter);
app.route('/api', systemRouter);

beforeEach(() => {
  mockDb.current?.close();
  mockDb.current = new Database(':memory:');
  runMigrations();
  getGmailWatcherStatus.mockReturnValue({ running: false });
  getOutlookWatcherStatus.mockReturnValue({ running: false });
  getTeamsWatcherStatus.mockReturnValue({ running: false });
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('every /system url keeps its path through the mounted routers', () => {
  it('answers GET /api/system/logs', async () => {
    const res = await app.request('/api/system/logs');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
  });

  it('answers GET /api/system/watchers', async () => {
    const res = await app.request('/api/system/watchers');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
  });

  it('answers GET /api/health', async () => {
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
  });

  it('lists POST /restart on servicesRouter without calling it', () => {
    expect(servicesRouter.routes.some((r) => r.method === 'POST' && r.path === '/restart')).toBe(true);
  });
});
