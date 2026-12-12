// A turn the engine started recalls memories about its own subject, not about whatever the owner last said in
// chat: the row that started the turn carries it. Every other turn is unchanged and recalls the owner's words.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => { /* not exercised */ } }));

import { runMigrations } from '../../db/migrations.js';
import { buildPerTurnRecallQuery } from '../recall-lane.js';
import { insertMessage, insertEngineEventIfAbsent } from '../message-store.js';
import { openTurnContext, endTurnContext } from '../../agent/turn-context.js';
import type { TurnAddress } from '../../agent/v2/turn-address.js';

const AGENT = 'agent-scheduled-run';
const PLUMBING = 'The plumbing under the sink is leaking again.';

// A scheduled run's row leads with the task and ends with book-keeping, and never mentions the owner's chat.
const BOOK_KEEPING = 'The routine keeps its own record of when it ran and where it wrote, and it does so in the '
  + 'order the runs happened, oldest first, without repeating a line it has already recorded.';
const RUN_CONTENT = '[SOURCE: SCHEDULER: automated scheduled task trigger, not a message from the user] '
  + '[Scheduled Task, Run #3] Weekly garden report\n'
  + 'Say what grew this week.\n\n'
  + 'Task ID: t-1\nRun ID: r-1\n\n'
  + BOOK_KEEPING.repeat(2);

let engineId: string;

/** The two owner rows, then the engine row that starts the scheduled run. Returns the engine row's id. */
function seed(): void {
  for (const text of [PLUMBING, PLUMBING.replace('leaking', 'dripping')]) {
    insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', content: text });
  }
  engineId = insertEngineEventIfAbsent({
    agentId: AGENT, role: 'user', content: RUN_CONTENT, originIntent: 'scheduler', work: null,
  }).id;
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, session_started_at) VALUES (?, ?, 'idle', '1970-01-01')")
    .run(AGENT, AGENT);
  seed();
});
afterEach(() => {
  endTurnContext(AGENT);
  mockDb.current?.close();
  mockDb.current = null;
});

const addressOf = (kind: TurnAddress['kind']): TurnAddress => ({ kind } as TurnAddress);

describe('a scheduled run recalls its own subject', () => {
  it('an engine turn recalls the run, not the owner\'s last chat message', () => {
    const ctx = openTurnContext(AGENT);
    ctx.address = addressOf('engine');
    ctx.triggerMessageId = engineId;
    const query = buildPerTurnRecallQuery(AGENT);
    expect(query).toContain('garden');
    expect(query).toContain('Say what grew');
    expect(query).not.toContain('plumbing');
    // Neither envelope head nor run book-keeping belongs in the query: it is the task, not its wrapping.
    expect(query).not.toContain('Scheduled Task');
    expect(query).not.toContain('Task ID');
    expect(query).not.toContain('The routine keeps');
  });

  it('a person turn still recalls the owner\'s last chat message', () => {
    const ctx = openTurnContext(AGENT);
    ctx.address = addressOf('person');
    ctx.triggerMessageId = engineId;
    expect(buildPerTurnRecallQuery(AGENT)).toContain('plumbing');
  });

  it('an engine turn whose trigger row is gone falls back to the owner\'s last chat message', () => {
    const ctx = openTurnContext(AGENT);
    ctx.address = addressOf('engine');
    ctx.triggerMessageId = 'no-such-row';
    expect(buildPerTurnRecallQuery(AGENT)).toContain('plumbing');
  });

  it('a turn with no address at all recalls the owner\'s last chat message', () => {
    expect(openTurnContext(AGENT).triggerMessageId, 'an engine row never becomes the query on its own').toBeUndefined();
    expect(buildPerTurnRecallQuery(AGENT)).toContain('plumbing');
  });
});
