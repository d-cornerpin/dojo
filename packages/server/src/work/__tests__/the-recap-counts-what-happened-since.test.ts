// The quiet recap: one sentence words what ran without the owner since T, what it spent, and how
// many action cards wait; when nothing happened there is nothing to say.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../db/connection.js', () => ({
  getDb: () => h.db, getReadOnlyDb: () => h.db, closeDb: () => {}, getDbPath: () => '',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => undefined, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { recapSince } from '../recap.js';
import { tellOwner } from '../../healer/owner-notices.js';
import { servicesRouter } from '../../gateway/routes/services.js';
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
  it('counts the one piece of work that ran without the owner', () => {
    turn({ turnNumber: 1, startedAt: at(1) });
    const recap = recapSince(at(0));
    expect(recap).toContain('1 piece of work ran without you (Vitals, While you were away)');
    expect(recap).toMatch(/^Since /);
  });

  it('leaves out a turn the owner started and a turn before the cutoff', () => {
    db.prepare(`INSERT INTO messages (id, agent_id, lane, role, content, channel, created_at, sent_at)
      VALUES ('msg-dash', ?, 'owner', 'user', 'a request', 'dashboard', ?, ?)`).run(WORKER, at(0), at(0));
    turn({ turnNumber: 1, startedAt: at(1), sourceMessageId: 'msg-dash' });
    turn({ turnNumber: 2, startedAt: at(-60) });
    expect(recapSince(at(0))).toBeNull();
  });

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

  it('stays silent for a standing card alone and names it beside work', () => {
    tellOwner(`stuck:${WORKER}`, 'an agent is stuck');
    expect(recapSince(at(0))).toBeNull();
    turn({ turnNumber: 1, startedAt: at(1) });
    const recap = recapSince(at(0));
    expect(recap).toContain('1 piece of work ran without you (Vitals, While you were away)');
    expect(recap).toContain('1 card is waiting for you.');
  });

  it('says nothing when nothing happened', () => {
    expect(recapSince(at(0))).toBeNull();
  });
});

describe('the recap route answers with the words or a plain refusal', () => {
  it('words what ran without the owner since the asked time', async () => {
    turn({ turnNumber: 1, startedAt: at(1) });
    const body = (await (await servicesRouter.request(`/recap?since=${at(0)}`)).json()) as {
      ok: boolean; data?: { words: string | null };
    };
    expect(body.ok).toBe(true);
    expect(body.data?.words).toContain('1 piece of work ran without you');
  });

  it('says there is nothing to say when nothing happened', async () => {
    const res = await servicesRouter.request(`/recap?since=${at(0)}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, data: { words: null } });
  });

  it('refuses a since that is not a positive time in milliseconds', async () => {
    tellOwner(`stuck:${WORKER}`, 'an agent is stuck');
    for (const query of ['?since=abc', '?since=-5', '', '?since=1700000000', '?since=1e20']) {
      const res = await servicesRouter.request(`/recap${query}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error: 'since must be a time in milliseconds' });
    }
  });
});
