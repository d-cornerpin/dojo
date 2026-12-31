// A pass that bought almost nothing brakes the next routine pass, never an emergency; a person writing to the agent
// frees its waiting writers but does not lift the brake (only the clock, a reset, a model change, a shrunken history
// or the writer's provider answering again do). Driven through `checkAndCompact`'s own outcome recording.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/one-writer-box.js')).connectionMock());
vi.mock('../../agent/model.js', async () => (await import('./helpers/one-writer-box.js')).modelMock());
vi.mock('../embeddings.js', () => ({ generateEmbedding: async () => new Float32Array([1, 0, 0, 0]), queueEmbedding: () => {}, storeEmbedding: async () => {}, refreshEmbedding: () => {} }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../tools/tool-docs.js', () => ({ measureAgentToolPayloadTokens: async () => 1000 }));
vi.mock('../../vault/archive.js', () => ({ archiveMessagesBeforeCompaction: () => 'archive-1', isDreamerIgnored: () => false, getArchiveHighWaterMark: () => null }));

import { box, seedBox, AGENT, OWN } from './helpers/one-writer-box.js';
import { checkAndCompact } from '../compaction.js';
import { measureView } from '../assembler.js';
import { compactionIsBraked, __resetBrakesForTests } from '../compaction-brakes.js';
import { clearOn, __resetSummaryWriterHealthForTests } from '../writer.js';

beforeEach(async () => {
  __resetBrakesForTests(); __resetSummaryWriterHealthForTests();
  await seedBox(24, 'Manifest line: crate, bay, weight, seal. '.repeat(6));   // folding it reclaims under the low-yield floor
});
afterEach(() => { box.db?.close(); box.db = null; });

/** The smallest window whose view budget reaches `tokens`, so the pass's room does not hang on the prompt's size. */
async function windowWithBudget(tokens: number): Promise<number> {
  for (let w = 4_000; w <= 64_000; w += 250) {
    if (await measureView(AGENT, OWN, { contextWindow: w }).then((v) => v.budgetTokens >= tokens, () => false)) return w;
  }
  throw new Error(`no window up to 64,000 gives a ${tokens}-token budget`);
}

describe('low yield brakes the next pass, and a person speaking does not lift it', () => {
  it('a forced pass that bought almost nothing brakes the routine pass, not an emergency; a person speaking leaves it on', async () => {
    // About 2,000 tokens of room: the protected recent half leaves a few hundred tokens of old rows, one summary's worth.
    const pass = await checkAndCompact(AGENT, OWN, await windowWithBudget(2_000), { force: true });
    expect(pass.leafCreated, 'the pass ran and wrote one summary').toBe(1);
    expect(pass.tokensReclaimed).toBeLessThan(2_000);
    expect(compactionIsBraked(AGENT, false), 'the routine pass backs off').toBe(true);
    expect(compactionIsBraked(AGENT, true), 'an emergency still runs').toBe(false);
    clearOn({ kind: 'person-spoke', agentId: AGENT });
    expect(compactionIsBraked(AGENT, false), 'a person speaking does not lift it').toBe(true);
  });

  it('judges by the room freed, not by how many summaries were written', async () => {
    // A few hundred tokens of room: each summary covers only a row or two.
    const pass = await checkAndCompact(AGENT, OWN, await windowWithBudget(300), { force: true });
    expect(pass.leafCreated, 'many tiny summaries').toBeGreaterThan(1);
    expect(pass.tokensReclaimed).toBeLessThan(2_000);
    expect(compactionIsBraked(AGENT, false), 'the routine pass backs off').toBe(true);
  });
});
