// The quiet recap says "or more" when more ran than the list it counts can hold.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/connection.js', () => ({
  getDb: () => h.db, getReadOnlyDb: () => h.db, closeDb: () => {}, getDbPath: () => '',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { recapSince } from '../recap.js';
import { T0, at, sqlTime } from '../../inspect/__tests__/seed.js';

const WORKER = 'agent-worker';

let db: Database.Database;

function turn(s: { turnNumber: number; startedAt: number; sourceMessageId?: string | null }): void {
  db.prepare(`INSERT INTO turns (agent_id, turn_number, kind, root_kind, root_id, source_message_id,
      started_at, ended_at, exit_reason, answered, effectful_calls)
    VALUES (?, ?, NULL, NULL, NULL, ?, ?, ?, 'answered', 1, 1)`).run(
    WORKER, s.turnNumber, s.sourceMessageId ?? null, sqlTime(s.startedAt), sqlTime(s.startedAt + 60_000),
  );
}

beforeEach(() => {
  db = new Database(':memory:');
  h.db = db;
  runMigrations();
  db.prepare("INSERT INTO agents (id, name, classification) VALUES (?, 'worker', 'apprentice')").run(WORKER);
});

describe('recapSince past the list it counts', () => {
  it('says "200 or more" when more turns ran than the list holds', () => {
    for (let i = 1; i <= 201; i++) turn({ turnNumber: i, startedAt: at(1) });
    expect(recapSince(at(0))).toContain('200 or more pieces of work ran without you');
  });

  it('still counts a short list exactly', () => {
    for (let i = 1; i <= 3; i++) turn({ turnNumber: i, startedAt: at(1) });
    expect(recapSince(at(0))).toContain('3 pieces of work ran without you');
  });
});
