// A Dreams report opens with one sentence of what happened since the previous report; with nothing in
// the window, or no previous report, the report reads exactly as before.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/connection.js', () => ({
  getDb: () => h.db, getReadOnlyDb: () => h.db, closeDb: () => {}, getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../config/platform.js', () => ({
  getPrimaryAgentId: () => 'primary',
  getDreamerAgentId: () => 'dreamer',
  getDreamerAgentName: () => 'Dreamer',
  isSetupCompleted: () => true,
}));
vi.mock('../../agent/spawner.js', () => ({ spawnAgent: vi.fn() }));
vi.mock('../../agent/runtime.js', () => ({
  getAgentRuntime: () => ({ handleMessage: vi.fn().mockResolvedValue(undefined) }),
}));
vi.mock('../../agent/v2/counterparty.js', () => ({ rehomeUnclaimedEngineEvents: vi.fn() }));

import { runMigrations } from '../../db/migrations.js';
import { spawnNextDreamerBatch } from '../maintenance.js';

const WORKER = 'agent-worker';
const RESUMED = 'Dream cycle finished after a mid-cycle restart.';
const DAY = 86_400_000;
const sqlTime = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

let db: Database.Database;

function turn(startedAt: number): void {
  db.prepare(`INSERT INTO turns (agent_id, turn_number, kind, root_kind, root_id, source_message_id,
      started_at, ended_at, exit_reason, answered, effectful_calls)
    VALUES (?, 1, NULL, NULL, NULL, NULL, ?, ?, 'answered', 1, 1)`).run(WORKER, sqlTime(startedAt), sqlTime(startedAt + 60_000));
}

function costRecord(usd: number, atMs: number): void {
  db.prepare(`INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens, cost_usd, created_at)
    VALUES ('c-1', ?, 'm-1', 'p-1', 10, 20, ?, ?)`).run(WORKER, usd, sqlTime(atMs));
}

function previousReport(atMs: number): void {
  db.prepare(`INSERT INTO dream_reports (id, report_text, created_at) VALUES ('old', 'earlier report', ?)`).run(sqlTime(atMs));
}

const newestReportText = (): string =>
  (db.prepare(`SELECT report_text FROM dream_reports WHERE id != 'old' ORDER BY created_at DESC LIMIT 1`).get() as { report_text: string }).report_text;

beforeEach(() => {
  db = new Database(':memory:');
  h.db = db;
  runMigrations();
  db.prepare("INSERT INTO agents (id, name, classification) VALUES (?, 'worker', 'apprentice')").run(WORKER);
});

describe('a Dreams report says what happened since the last one', () => {
  it('opens with the Since sentence when work ran and money was spent after the previous report', async () => {
    const now = Date.now();
    previousReport(now - 2 * DAY);
    turn(now - DAY);
    costRecord(0.5, now - DAY);
    await spawnNextDreamerBatch('primary');
    const [first, second] = newestReportText().split('\n');
    expect(first).toMatch(/^Since /);
    expect(first).toContain('piece of work ran without you');
    expect(first).toContain('$0.50 spent');
    expect(second).toMatch(new RegExp(`^${RESUMED}`));
  });

  it('reads exactly as before when nothing happened since the previous report', async () => {
    previousReport(Date.now() - 2 * DAY);
    await spawnNextDreamerBatch('primary');
    expect(newestReportText()).toMatch(new RegExp(`^${RESUMED}`));
  });

  it('has no sentence when there is no previous report', async () => {
    turn(Date.now() - DAY);
    await spawnNextDreamerBatch('primary');
    expect(newestReportText()).toMatch(new RegExp(`^${RESUMED}`));
  });
});
