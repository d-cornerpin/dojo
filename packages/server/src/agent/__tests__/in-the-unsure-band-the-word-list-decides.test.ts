// asserts_board_state: the decision model answers below 0.3 and at 0.7 or above; between, its word list decides.
// A memory note's obligation has no word list: inside the band it is not refused. The endpoint answers scripted probabilities.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  getDbPath: () => ':memory:',
}));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import '../decision-ask.js';
import { __forgetResidencyForTests } from '../decide.js';
import { askReplyClaims, replyClaim, type ReplyClaim } from '../v2/reply-claims.js';
import { isObligationNote } from '../../work/obligation-memory.js';
import { installDecisionModel, scriptDecisions, yes } from './decision-fake.js';

let n = 0;
beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(mockDb.current); __forgetResidencyForTests(); installDecisionModel(mockDb.current); });
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

async function claim(name: ReplyClaim, reply: string): Promise<boolean | undefined> {
  const at = { agentId: `a-${++n}`, messageId: `m-${n}` };
  await askReplyClaims({ toolResults: [] } as never, { ...at, db: { prepare: () => ({ get: () => undefined }) }, turnNumber: 1, result: { toolCalls: [] }, lastUserMessageContent: 'ok?' } as never, reply);
  return replyClaim(at, name);
}

const CASES: Array<{ name: string; listYes: string; listNo: string; ask: (text: string) => Promise<boolean | undefined> }> = [
  { name: 'asserts_board_state', listYes: 'Your dentist reminder is still scheduled.', listNo: 'The shop closes at six.', ask: (t) => claim('asserts_board_state', t) },
];

describe('inside the unsure band the word list decides', () => {
  for (const { name, listYes, listNo, ask } of CASES) {
    it(`${name}: at 0.5 the list answers, both ways`, async () => {
      scriptDecisions(() => yes(0.5));
      expect(await ask(listYes)).toBe(true);
      expect(await ask(listNo)).toBe(false);
    });
    it(`${name}: outside the band the model answers, whatever the list says`, async () => {
      scriptDecisions(() => yes(0.2));
      expect(await ask(listYes)).toBe(false);
      scriptDecisions(() => yes(0.8));
      expect(await ask(listNo)).toBe(true);
    });
  }
  it('standing_promise: at 0.5 there is no verdict, whatever the reply says', async () => {
    scriptDecisions(() => yes(0.5));
    expect(await claim('standing_promise', "From now on I'll keep replies short.")).toBeUndefined();
  });
  it('obligation: at 0.5 there is no verdict, so the vault writer does not refuse', async () => {
    scriptDecisions(() => yes(0.5));
    expect(await isObligationNote('a-1', 'I need to send the invoice to the landlord.')).toBe(false);
  });
});
