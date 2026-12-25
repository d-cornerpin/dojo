// A once-only warning is cleared by an answer written after it was read: every copy written in the answer that
// raised it is warned too, and the repeat in the next answer runs.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type { ToolCall } from '@dojo/shared';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../../config/platform.js', async (orig) => ({ ...(await orig<object>()), isPrimaryAgent: () => true }));

import { runMigrations } from '../../../../../db/migrations.js';
import { initState } from '../../../state.js';
import { runRefusalGates } from '../refusal-gates.js';
import { OnceKeys } from '../../../../turn-context.js';

const MAIN = 'main-agent';
const discard = (): ToolCall => ({ id: randomUUID(), name: 'vault_discard_archives', arguments: {} });

/** One answer's calls through the gates, in order: true where the call is warned instead of run. */
function answer(calls: ToolCall[], seen: Set<string>): boolean[] {
  const state = initState({ agentId: MAIN, turnNumber: 1, lastUserMessageContent: null } as never);
  const ctx = { agentId: MAIN, turnNumber: 1, turnCtx: { root: null, refusedOnceSigs: seen }, result: { toolCalls: calls } };
  return calls.map((tc) => runRefusalGates(state as never, tc as never, ctx as never).refusal !== null);
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
});

describe('a warning raised in an answer', () => {
  it('holds the second copy in that answer too, and lets the next answer run it', () => {
    const seen = new OnceKeys();
    expect(answer([discard(), discard()], seen)).toEqual([true, true]);
    expect(answer([discard(), discard()], seen)).toEqual([false, false]);
  });
});
