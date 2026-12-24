// The KV window is budgeted against the whole box: desktop reserve, engine, model weights and
// other resident models are each subtracted, and residents come from what the runtime registers.
import { describe, it, expect, vi, afterEach } from 'vitest';
import Database from 'better-sqlite3';

import {
  kvBudgetBytes, pickDesktopReserve, otherResidentWeights, ENGINE_RESERVE_BYTES, computeAndStoreRecommendedNumCtx,
} from '../num-ctx-calculator.js';
import { runMigrations } from '../../db/migrations.js';

const mockDb = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, getDbPath: () => ':memory:' }));

const GIB = 1024 ** 3;
/** A 16 GiB desktop box. */
const SIXTEEN_GB = 16 * GIB;
/** A 4b model's weights, as the runtime reports them. */
const SMALL_MODEL_WEIGHTS = Math.floor(2.5 * GIB);
/** ~90 KiB per token for that model's KV cache (2 × 36 blocks × 8 kv-heads × 80 head-dim × 2 bytes). */
const KV_BYTES_PER_TOKEN = 2 * 36 * 8 * 80 * 2;

describe('the desktop reserve is the number the incident taught', () => {
  it('⚠ AT LEAST 6 GiB — the old 4 GiB floor is what was promised while 10 GB was in use', () => {
    // macOS plus a browser and a screen-sharing session is a multi-gigabyte obligation.
    expect(pickDesktopReserve(SIXTEEN_GB)).toBeGreaterThanOrEqual(6 * GIB);
    expect(pickDesktopReserve(8 * GIB)).toBeGreaterThanOrEqual(6 * GIB);
  });

  it('grows with the box, because a bigger machine runs bigger other things — but is capped', () => {
    expect(pickDesktopReserve(64 * GIB)).toBeGreaterThan(pickDesktopReserve(SIXTEEN_GB));
    expect(pickDesktopReserve(128 * GIB)).toBeLessThanOrEqual(12 * GIB);
  });

  it('⚠ THE OLD 12.5% WAS NEVER THE POLICY ON A SMALL BOX, which is why it read as safe', () => {
    expect(Math.floor(SIXTEEN_GB * 0.125)).toBeLessThan(4 * GIB);
    expect(pickDesktopReserve(SIXTEEN_GB)).toBeGreaterThan(Math.floor(SIXTEEN_GB * 0.125));
  });
});

describe('the budget is against the whole box, not installed RAM', () => {
  const oldPolicyAvailable = (total: number, weights: number): number => {
    const headroom = Math.max(4 * GIB, Math.min(8 * GIB, Math.floor(total * 0.125)));
    return total - headroom - weights;
  };

  it('⚠ THE INCIDENT, IN ONE COMPARISON: the old budget vs the new one on that box', () => {
    const embedder = Math.floor(0.3 * GIB);
    const now = kvBudgetBytes({
      totalRamBytes: SIXTEEN_GB,
      weightsBytes: SMALL_MODEL_WEIGHTS,
      otherResidentWeightsBytes: embedder,
    });
    const before = oldPolicyAvailable(SIXTEEN_GB, SMALL_MODEL_WEIGHTS);
    expect(before).toBeGreaterThan(9 * GIB);
    expect(now).toBeLessThan(before - 3 * GIB);
  });

  it('⚠ AND THE HONEST LIMIT OF THIS FIX, measured rather than claimed', () => {
    // A 4b's whole context costs ~2.5 GiB of KV, so the box has room and the model's max is what binds.
    const now = kvBudgetBytes({
      totalRamBytes: SIXTEEN_GB,
      weightsBytes: SMALL_MODEL_WEIGHTS,
      otherResidentWeightsBytes: Math.floor(0.3 * GIB),
    });
    const smallModelFullContextCost = 28_672 * KV_BYTES_PER_TOKEN;
    expect(smallModelFullContextCost).toBeLessThan(3 * GIB);
    expect(now).toBeGreaterThan(smallModelFullContextCost);

    const bigWeights = Math.floor(6 * GIB);
    expect(oldPolicyAvailable(SIXTEEN_GB, bigWeights)).toBeGreaterThan(3 * GIB);
    expect(kvBudgetBytes({
      totalRamBytes: SIXTEEN_GB, weightsBytes: bigWeights, otherResidentWeightsBytes: Math.floor(0.3 * GIB),
    })).toBeLessThan(2.5 * GIB);
  });

  it('every obligation is actually subtracted, and each one matters on its own', () => {
    const base = { totalRamBytes: SIXTEEN_GB, weightsBytes: SMALL_MODEL_WEIGHTS, otherResidentWeightsBytes: 0 };
    const withEmbedder = kvBudgetBytes({ ...base, otherResidentWeightsBytes: GIB });
    // Ollama's keep_alive keeps other models resident, so the box holds the sum and all must come off.
    expect(withEmbedder).toBe(kvBudgetBytes(base) - GIB);
    expect(ENGINE_RESERVE_BYTES).toBeGreaterThan(0);
    expect(kvBudgetBytes(base)).toBe(
      SIXTEEN_GB - pickDesktopReserve(SIXTEEN_GB) - ENGINE_RESERVE_BYTES - SMALL_MODEL_WEIGHTS,
    );
  });

  it('a box with no room comes out NEGATIVE rather than optimistic', () => {
    // Negative on purpose: the caller turns it into the floor; no recommendation means Ollama picks.
    const budget = kvBudgetBytes({
      totalRamBytes: 8 * GIB, weightsBytes: 7 * GIB, otherResidentWeightsBytes: 0,
    });
    expect(budget).toBeLessThan(0);
  });

  it('a big box still gets a big window — this is not a blanket shrink', () => {
    const budget = kvBudgetBytes({
      totalRamBytes: 128 * GIB, weightsBytes: 40 * GIB, otherResidentWeightsBytes: 2 * GIB,
    });
    expect(budget).toBeGreaterThan(70 * GIB);
  });
});

describe('the other-resident-models reserve reads the runtime, not a column', () => {
  const installed = [
    { name: 'small-local:4b', size: Math.floor(2.5 * GIB) },
    { name: 'an-embedder:latest', size: Math.floor(0.3 * GIB) },
    { name: 'a-bigger-local:14b', size: Math.floor(9 * GIB) },
    { name: 'not-registered:7b', size: Math.floor(4 * GIB) },
  ];

  it('counts every always-resident model, and of the others only the largest the slots can hold', () => {
    const sum = (slots: number): number => otherResidentWeights('small-local:4b', installed,
      ['an-embedder'], ['small-local:4b', 'a-bigger-local:14b', 'not-registered:7b'], slots);
    expect(sum(1)).toBe(Math.floor(0.3 * GIB));   // the one slot is this model's own
    expect(sum(2)).toBe(Math.floor(0.3 * GIB) + Math.floor(9 * GIB));
    expect(sum(3)).toBe(Math.floor(0.3 * GIB) + Math.floor(9 * GIB) + Math.floor(4 * GIB));
  });

  it('⚠ AN ALWAYS-RESIDENT MODEL takes no slot, so the others keep all of them', () => {
    expect(otherResidentWeights('an-embedder:latest', installed, ['an-embedder'], ['small-local:4b', 'a-bigger-local:14b'], 1))
      .toBe(Math.floor(9 * GIB));
  });
});

describe('the stored recommendation charges only what the box can hold at once', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a 64 GiB box with three enabled 20 GiB models and one slot is not sized at the floor', async () => {
    const db = new Database(':memory:');
    mockDb.current = db;
    runMigrations(db);
    db.prepare("INSERT INTO providers (id, name, type, base_url, auth_type, is_validated, host_ram_gb) VALUES ('box', 'Box', 'ollama', 'http://gpu-box:11434', 'none', 1, 64)").run();
    for (const name of ['a:20b', 'b:20b', 'c:20b']) {
      db.prepare("INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled) VALUES (?, 'box', ?, ?, '[]', 1)").run(name, name, name);
    }
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).endsWith('/api/tags')
      ? Response.json({ models: ['a:20b', 'b:20b', 'c:20b'].map((name) => ({ name, size: 20 * GIB })) })
      : Response.json({ model_info: {
        'general.architecture': 'x', 'x.context_length': 32_768, 'x.block_count': 36,
        'x.attention.head_count': 8, 'x.attention.head_count_kv': 8, 'x.embedding_length': 640,
      } }))));
    expect(await computeAndStoreRecommendedNumCtx('a:20b')).toBe(32_768);
  });
});
