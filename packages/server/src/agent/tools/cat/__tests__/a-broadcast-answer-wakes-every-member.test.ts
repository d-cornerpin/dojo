// ════════════════════════════════════════════════════════════════════════════════════════
// A BROADCAST ANSWER WAKES EVERY MEMBER.
//
// The tool's own description says "Wake intents (QUESTION/ASSIGN/BLOCK/ANSWER/DELIVERABLE)
// wake EVERY member", but `broadcast_to_group` woke only QUESTION/ASSIGN/BLOCK: an ANSWER,
// DELIVERABLE, COMPLETE or FAIL broadcast reached every member asleep. The one rule for
// "does this intent wake the receiver?" lives in `isNoWakeIntent` (FYI and STATUS only);
// the broadcast must use that same rule, not a second list.
//
// Set-up is the one from `a-broadcast-that-reached-nobody-is-an-error.test.ts`: in-memory DB,
// a group of sender plus two idle members, the mocked transport's `deliverA2AMessage` replaced
// while the real `isNoWakeIntent` is kept (spread of `importOriginal()`). The assertion is on
// the arguments the delivery received, through the real tool entry.
// ════════════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../db/connection.js', async () => {
  const os = await import('node:os');
  const p = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => p.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-bc-wake', 'dojo.db'),
  };
});

/** THE TRANSPORT, under the test's control: delivery is a spy, the wake rule stays real. */
const deliverSpy = vi.fn();
vi.mock('../../../a2a-transport.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../a2a-transport.js')>()),
  deliverA2AMessage: (...a: unknown[]) => deliverSpy(...(a as [])),
}));

vi.mock('../../../../gateway/ws.js', () => ({
  broadcast: () => undefined,
  stampPersistedRow: (e: unknown) => e,
}));

import { agentsHandlers } from '../agents.js';
import { runMigrations } from '../../../../db/migrations.js';

const SENDER = 'courier';
const MEMBER_A = 'herald';
const MEMBER_B = 'scribe';
const GROUP = 'group-fictional-wake';

/** The tool, through the door the model actually calls. */
async function broadcast(intent: string): Promise<void> {
  const h = agentsHandlers['broadcast_to_group'];
  await h({
    agentId: SENDER,
    args: { group_id: GROUP, payload: 'hi', intent },
  } as unknown as Parameters<typeof h>[0]);
}

/** Every delivery the spy saw, and whether it woke its receiver. */
function deliveredRequiresResponse(): boolean[] {
  return deliverSpy.mock.calls.map((call) => (call[0] as { requiresResponse: boolean }).requiresResponse);
}

beforeEach(() => {
  vi.clearAllMocks();
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  db.pragma('foreign_keys = ON');
  db.prepare(
    `INSERT INTO agent_groups (id, name, created_by) VALUES (?, 'The Fictional Lane', ?)`,
  ).run(GROUP, SENDER);
  const insert = db.prepare(
    `INSERT INTO agents (id, name, status, group_id, session_started_at)
     VALUES (?, ?, ?, ?, '1970-01-01')`,
  );
  insert.run(SENDER, 'Courier', 'idle', GROUP);
  insert.run(MEMBER_A, 'Herald', 'idle', GROUP);
  insert.run(MEMBER_B, 'Scribe', 'idle', GROUP);
});

describe('a broadcast ANSWER wakes every member', () => {
  it('ANSWER and COMPLETE wake both members; FYI does not', async () => {
    deliverSpy.mockResolvedValue({ delivered: true, threadId: 't', messageId: 'x' });

    await broadcast('ANSWER');
    expect(deliverSpy).toHaveBeenCalledTimes(2);
    expect(deliveredRequiresResponse()).toEqual([true, true]);

    deliverSpy.mockClear();
    await broadcast('COMPLETE');
    expect(deliverSpy).toHaveBeenCalledTimes(2);
    expect(deliveredRequiresResponse()).toEqual([true, true]);

    deliverSpy.mockClear();
    await broadcast('FYI');
    expect(deliverSpy).toHaveBeenCalledTimes(2);
    expect(deliveredRequiresResponse()).toEqual([false, false]);
  });
});
