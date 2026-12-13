// A tip is told once ever: a told row under its key ends it, whatever its words, and a dismissal does not revive it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
const frames = vi.hoisted(() => [] as Array<{ error?: string; cardKey?: string; cardClass?: string; severity?: string }>);
vi.mock('../../gateway/ws.js', () => ({ broadcast: (f: object) => { frames.push(f); }, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { dismissOwnerNotice, tipOnce } from '../owner-notices.js';
import { servedOwnerNotices } from '../owner-notice-kinds.js';

const tips = () => frames.filter((f) => f.cardKey?.startsWith('tip:') && f.severity !== 'info');

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(mockDb.current); frames.length = 0; });
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('a tip', () => {
  it('is pushed once as an informational card naming its subject', () => {
    tipOnce('helper', 'Clerk');
    expect(tips()).toHaveLength(1);
    expect(tips()[0].cardClass).toBe('informational');
    expect(tips()[0].error).toContain('Clerk');
    expect(tips()[0].error).toContain('Agents page');
  });

  it('is not told again under another name', () => {
    tipOnce('helper', 'Clerk');
    tipOnce('helper', 'Other');
    expect(tips()).toHaveLength(1);
  });

  it('is not told again after he dismissed it', () => {
    tipOnce('helper', 'Clerk');
    dismissOwnerNotice('tip:helper');
    tipOnce('helper', 'Third');
    expect(tips()).toHaveLength(1);
  });

  it('told while no dashboard was open is served at one load, once', () => {
    tipOnce('technique', 'Weekly review');
    expect(servedOwnerNotices().filter((c) => c.cardKey === 'tip:technique')).toHaveLength(1);
    expect(servedOwnerNotices().filter((c) => c.cardKey === 'tip:technique')).toHaveLength(0);
  });

  it('of one kind does not stop a tip of another', () => {
    tipOnce('helper', 'Clerk');
    tipOnce('technique', 'Weekly review');
    expect(tips().map((f) => f.cardKey)).toEqual(['tip:helper', 'tip:technique']);
  });
});
