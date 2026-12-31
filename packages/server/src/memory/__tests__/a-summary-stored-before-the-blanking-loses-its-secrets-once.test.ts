// A summary stored whole by an older version may hold a typed key or a saved password: the first boot blanks it,
// once, and leaves every other word, the note's kind and its marks as they were.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { addCredential } from '../../credentials/store.js';
import { forgetHandedCredentialValues } from '../../credentials/secret-values.js';
import { BOOT_SETTLE_MS, scheduleLegacyRebuildAtBoot } from '../legacy-rebuild-boot.js';

const db = (): Database.Database => mockDb.current!;
const KEY = `sk-${'a1B2c3D4'.repeat(5)}`;
const PASSWORD = 'plum-Garden-41';

function store(id: string, content: string): void {
  db().prepare(`INSERT INTO summaries (id, agent_id, depth, kind, content, token_count, earliest_at, latest_at)
    VALUES (?, 'main', 0, 'kept_whole', ?, 999, '2026-01-01', '2026-01-01')`).run(id, content);
}
const stored = (id: string): { content: string; kind: string } => db().prepare('SELECT content, kind FROM summaries WHERE id = ?').get(id) as { content: string; kind: string };
const marked = (): unknown => db().prepare("SELECT value FROM config WHERE key = 'stored_summaries_blanked_at'").pluck().get();

async function boot(): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  scheduleLegacyRebuildAtBoot();
  vi.advanceTimersByTime(BOOT_SETTLE_MS);
  vi.useRealTimers();
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations(mockDb.current);
  db().prepare("INSERT INTO agents (id, name, status, config) VALUES ('main', 'Main', 'idle', '{}')").run();
});
afterEach(() => { vi.useRealTimers(); mockDb.current?.close(); mockDb.current = null; });

describe('summaries stored before the blanking', () => {
  it('lose a typed key and a saved password at the first boot, and only then', async () => {
    addCredential('router', { username: 'household', password: PASSWORD }, null, 'main');
    store('first', `The owner typed ${KEY} for the household weather page.`);
    for (let i = 0; i < 45; i++) store(`plain-${i}`, `Note ${i}: the household plants tomatoes.`);
    store('last', `The router opens with ${PASSWORD} at the back door.`);
    forgetHandedCredentialValues();   // the read of the logins at start failed
    await boot();
    await vi.waitFor(() => expect(marked()).toBeTruthy());
    expect(stored('first')).toEqual({ content: 'The owner typed <redacted-credential> for the household weather page.', kind: 'kept_whole' });
    expect(stored('last').content).toBe('The router opens with <redacted-credential> at the back door.');
    expect(stored('plain-44').content).toBe('Note 44: the household plants tomatoes.');

    const at = marked();
    store('later', `A row put here by hand: ${KEY}`);
    await boot();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stored('later').content).toContain(KEY);
    expect(marked()).toBe(at);
  });
});
