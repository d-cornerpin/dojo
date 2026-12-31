// An agent paused on purpose has nothing to heal: at a server start, in the daily report and in the agents' list
// it is left alone, session and all. An agent the error loop paused, or one in error, is still raised.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../services/imessage-bridge.js', () => ({ sendAlert: vi.fn() }));
vi.mock('../../agent/runtime.js', async (real) => ({ ...await real<object>(), getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));

import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { freshBoard, call, MAIN, WORKER, OTHER } from '../../work/done/__tests__/helpers/decision-world.js';
import { recordError } from '../../agent/errors.js';
import { writeAgentStatus } from '../../agent/agent-status.js';
import { drainRecoveryNotices, onAgentInjured, onAgentRecovered, rehydrateInjuredAgents } from '../injury-recovery.js';
import { compileDiagnosticReport } from '../diagnostic.js';

const HEALER = 'hl';
/** The agents the Healer was told are injured, read from its inbox. */
const alerts = (): string[] => (doneDb().prepare("SELECT content FROM messages WHERE agent_id = ? AND content LIKE '%[INJURY ALERT]%' ORDER BY rowid")
  .all(HEALER) as Array<{ content: string }>).map((m) => /\(\w+, ID: ([^)]+)\)/.exec(m.content)![1]);
const row = (id: string): unknown => doneDb().prepare('SELECT status, session_started_at, last_error, recovery_attempts FROM agents WHERE id = ?').get(id);
const trip = (id: string): void => { for (let i = 0; i < 5; i++) recordError(id); };
/** The grace periods pass; OTHER, in error in every case, is the last one raised. */
const graceOver = async (): Promise<void> => {
  await vi.runAllTimersAsync();
  await vi.waitFor(() => expect(alerts()).toContain(OTHER));
};
const start = async (): Promise<void> => { rehydrateInjuredAgents(); await graceOver(); };

beforeEach(() => {
  freshBoard();
  doneDb().prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Healer', 'idle')").run(HEALER);
  doneDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('healer_agent_id', ?)").run(HEALER);
  writeAgentStatus(OTHER, 'error', { lastError: 'boom' });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(async () => {
  for (const id of [MAIN, WORKER, OTHER]) onAgentRecovered(id);   // the next case is told afresh
  await drainRecoveryNotices();
  vi.useRealTimers();
});

describe('an agent paused on purpose is not an injury', () => {
  it('a start raises nothing for it and leaves its session, an old error on its row or not', async () => {
    doneDb().prepare("UPDATE agents SET session_started_at = '2026-01-02 03:04:05', recovery_attempts = 2").run();
    writeAgentStatus(MAIN, 'paused');
    writeAgentStatus(WORKER, 'paused', { lastError: 'an old fault' });
    const before = [row(MAIN), row(WORKER)];
    await start();
    expect(alerts()).toEqual([OTHER]);
    expect([row(MAIN), row(WORKER)]).toEqual(before);
  });

  it('a start still raises an agent the error loop paused and one in error', async () => {
    trip(WORKER);
    await start();
    expect(alerts().sort()).toEqual([OTHER, WORKER].sort());
  });

  it('a pause by the error loop is not made without its record; the next error makes both', () => {
    doneDb().exec("CREATE TEMP TRIGGER no_record BEFORE INSERT ON main.error_loop_state WHEN NEW.kind = 'paused' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    try { trip(WORKER); } finally { doneDb().exec('DROP TRIGGER no_record'); }
    expect(row(WORKER)).not.toMatchObject({ status: 'paused' });
    expect(recordError(WORKER)).toBe(true);
    expect(row(WORKER)).toMatchObject({ status: 'paused' });
  });

  it('a trip that ended does not make a later pause an injury', async () => {
    trip(WORKER);
    writeAgentStatus(WORKER, 'idle');
    writeAgentStatus(WORKER, 'paused');
    await start();
    expect(alerts()).toEqual([OTHER]);
  });

  it('an agent in error that is paused before the Healer is told is left alone', async () => {
    writeAgentStatus(WORKER, 'error', { lastError: 'boom' });
    onAgentInjured(WORKER, 'boom');
    onAgentInjured(OTHER, 'boom');
    writeAgentStatus(WORKER, 'paused');
    await graceOver();
    expect(alerts()).toEqual([OTHER]);
  });

  it('the report does not name it; the one the error loop paused is named', () => {
    writeAgentStatus(MAIN, 'paused');
    trip(WORKER);
    const named = compileDiagnosticReport().items.filter((i) => i.code === 'AGENT_PAUSED').map((i) => i.agentId);
    expect(named).toEqual([WORKER]);
  });

  it('neither the list nor a refused message offers a reset for it', async () => {
    writeAgentStatus(OTHER, 'idle');
    writeAgentStatus(WORKER, 'paused');
    const seen = [await call(MAIN, 'list_agents', { verbose: true }), await call(MAIN, 'list_agents', {}),
      await call(OTHER, 'send_to_agent', { agent: WORKER, intent: 'QUESTION', payload: 'Is the report ready?' })];
    for (const { content } of seen) {
      expect(content).toContain('PAUSED');
      expect(content).not.toContain('reset_session');
    }
  });
});
