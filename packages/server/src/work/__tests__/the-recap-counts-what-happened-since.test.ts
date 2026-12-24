// The dream report's recap words what was spent since T and how many action cards wait; the visit
// message (GET /recap) says only the cards that wait, whatever was spent.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/connection.js', () => ({
  getDb: () => h.db, getReadOnlyDb: () => h.db, closeDb: () => {}, getDbPath: () => '',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { recapSince } from '../recap.js';
import { tellOwner, tipOnce } from '../../healer/owner-notices.js';
import { servicesRouter } from '../../gateway/routes/services.js';
import { T0, at, sqlTime } from '../../inspect/__tests__/seed.js';

const WORKER = 'agent-worker';

let db: Database.Database;

function costRecord(id: string, usd: number, atMs: number): void {
  db.prepare(`INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens,
      cost_usd, created_at)
    VALUES (?, ?, 'm-1', 'p-1', 10, 20, ?, ?)`).run(id, WORKER, usd, sqlTime(atMs));
}

beforeEach(() => {
  db = new Database(':memory:');
  h.db = db;
  runMigrations();
  db.prepare("INSERT INTO agents (id, name, classification) VALUES (?, 'worker', 'apprentice')").run(WORKER);
});

describe('recapSince, the quiet recap of what happened since', () => {
  it('spends only the rows after the cutoff', () => {
    costRecord('c-1', 0.30, at(1));
    costRecord('c-2', 0.12, at(2));
    costRecord('c-old', 0.10, at(-60));
    expect(recapSince(at(0))).toContain('$0.42 spent');
  });

  it('shows no spend clause under one cent', () => {
    costRecord('c-tiny', 0.004, at(1));
    expect(recapSince(at(0))).toBeNull();
  });

  it('stays silent for a standing card alone and names it beside spend', () => {
    tellOwner(`stuck:${WORKER}`, 'an agent is stuck');
    expect(recapSince(at(0))).toBeNull();
    costRecord('c-1', 0.30, at(1));
    const recap = recapSince(at(0));
    expect(recap).toContain('$0.30 spent');
    expect(recap).toContain('1 card is waiting for you.');
  });

  it('does not count a card that only informs as waiting for the owner', () => {
    tipOnce('schedule', 'Morning digest');
    costRecord('c-1', 0.30, at(1));
    const recap = recapSince(at(0));
    expect(recap).toContain('$0.30 spent');
    expect(recap).not.toContain('waiting for you');
  });
});

describe('the recap route says only the cards waiting', () => {
  const words = async (): Promise<unknown> => (await servicesRouter.request('/recap')).json();

  it('names a waiting card with nothing spent', async () => {
    tellOwner(`stuck:${WORKER}`, 'an agent is stuck');
    expect(await words()).toEqual({ ok: true, data: { words: '1 card is waiting for you.' } });
    db.prepare("INSERT INTO agents (id, name, classification) VALUES ('agent-other', 'other', 'apprentice')").run();
    tellOwner('stuck:agent-other', 'another agent is stuck');
    expect(await words()).toEqual({ ok: true, data: { words: '2 cards are waiting for you.' } });
  });

  it('says nothing for money spent or a card that only informs', async () => {
    costRecord('c-1', 0.30, at(1));
    tipOnce('schedule', 'Morning digest');
    expect(await words()).toEqual({ ok: true, data: { words: null } });
  });
});
