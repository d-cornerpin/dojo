// One budget, one estimator: every memory number (divisor, 0.96 threshold, derived reserve,
// clamped window policy, prompt-fit rule) is pinned here so nothing can re-derive it.

import { describe, it, expect } from 'vitest';
import {
  CHARS_PER_TOKEN,
  estimateTokens,
  estimateStoredTokens,
  getFreshTailCount,
  contextWindowPolicy,
  assertSystemPromptFits,
  SystemPromptTooLargeError,
  CONTEXT_THRESHOLD,
  OUTPUT_RESERVE_TOKENS,
  toolAndOutputReserve,
} from '../budget.js';
import { FX } from '../../../../../deploy/checks/fixture-vocabulary.mjs';

describe('the ONE estimator', () => {
  it('divides by 4 — the divisor the measurement chose, not the one inherited', () => {
    expect(CHARS_PER_TOKEN).toBe(4);
    expect(estimateTokens('a'.repeat(400))).toBe(100);
    expect(estimateTokens('a'.repeat(401))).toBe(101); // ceil, never floor
    expect(estimateTokens('')).toBe(0);
  });

  it('estimateStoredTokens is estimateTokens with the row-cost floor, not a second estimator', () => {
    // Stored rows floor at 1 token: a row that costs nothing to carry does not exist.
    expect(estimateStoredTokens('')).toBe(1);
    expect(estimateStoredTokens('abc')).toBe(1);
    expect(estimateStoredTokens('a'.repeat(400))).toBe(estimateTokens('a'.repeat(400)));
  });

  it('is monotone and never negative for any input the tree can hand it', () => {
    let last = -1;
    for (const n of [0, 1, 3, 4, 5, 99, 100, 4001, 1_000_000]) {
      const t = estimateTokens('x'.repeat(n));
      expect(t).toBeGreaterThanOrEqual(0);
      expect(t).toBeGreaterThanOrEqual(last);
      last = t;
    }
  });
});

describe('the ONE threshold (owner ruling, PHASE-3 T0b, 2026-07-26)', () => {
  it('is 0.96 — the admission fill. (t194, owner decision 7: the 0.90 warn and 0.99 block lines are deleted)', async () => {
    expect(CONTEXT_THRESHOLD).toBe(0.96);
    const budget = await import('../budget.js') as Record<string, unknown>;
    expect(budget.CONTEXT_WARN_THRESHOLD).toBeUndefined();
    expect(budget.CONTEXT_BLOCK_THRESHOLD).toBeUndefined();
  });
});

// contextWindowPolicy requires a measured payload; these are the primary agent's live figures.
const MEASURED_PRIMARY = { toolPayloadTokens: 17_502, maxOutputTokens: 64_000 };
const RESERVE_PRIMARY = 17_502 + OUTPUT_RESERVE_TOKENS;

describe('the reserve — DERIVED from the measured payload, never a constant (PHASE-3 T4)', () => {
  it('is the measured tools payload PLUS the derived output allowance', () => {
    expect(toolAndOutputReserve(MEASURED_PRIMARY)).toBe(RESERVE_PRIMARY);
    // The reserve must move with the payload, which a constant cannot.
    expect(toolAndOutputReserve({ toolPayloadTokens: 5_800, maxOutputTokens: 64_000 }))
      .toBe(5_800 + OUTPUT_RESERVE_TOKENS);
  });

  it('the output half is the transports own floor, not a number this module picked', () => {
    // 4096 is the stricter transport floor; real outputs fit under it at p99.9.
    expect(OUTPUT_RESERVE_TOKENS).toBe(4096);
  });

  it('caps the output half at what the model can actually emit', () => {
    // Reserving 4,096 from a model that tops out at 2,048 sets aside room nothing can use.
    expect(toolAndOutputReserve({ toolPayloadTokens: 1_000, maxOutputTokens: 2_048 }))
      .toBe(1_000 + 2_048);
    // An unknown cap uses the floor rather than inventing one.
    expect(toolAndOutputReserve({ toolPayloadTokens: 1_000 })).toBe(1_000 + OUTPUT_RESERVE_TOKENS);
  });

  it('THE OLD 15,000 WAS SMALLER THAN THE TOOL SCHEMAS ALONE — the defect, in arithmetic', () => {
    // A 15,000 constant reserve puts budget + tools above the window before any output.
    const cw = 32_000;
    const oldBudget = Math.floor(0.96 * cw) - 15_000;
    expect(oldBudget + MEASURED_PRIMARY.toolPayloadTokens).toBeGreaterThan(cw);   // 33,222 > 32,000

    // The derived reserve closes it exactly: budget + reserve = floor(0.96·cw).
    const p = contextWindowPolicy(cw, MEASURED_PRIMARY);
    expect(p.assemblyBudgetTokens + p.toolAndOutputReserve).toBe(Math.floor(0.96 * cw));
    expect(p.assemblyBudgetTokens + MEASURED_PRIMARY.toolPayloadTokens).toBeLessThan(cw);
  });

  it('never goes negative on a payload bigger than the window', () => {
    const p = contextWindowPolicy(8_000, { toolPayloadTokens: 90_000 });
    expect(p.assemblyBudgetTokens).toBe(0);
  });
});

describe('ContextWindowPolicy — the numbers, in one place, clamped', () => {
  it('derives the assembly budget the assembler and the compaction gate BOTH used to derive privately', () => {
    const p = contextWindowPolicy(200_000, MEASURED_PRIMARY);
    expect(p.contextWindow).toBe(200_000);
    expect(p.compactionThreshold).toBe(0.96);
    expect(p.toolAndOutputReserve).toBe(RESERVE_PRIMARY);
    expect(p.assemblyBudgetTokens).toBe(Math.floor(0.96 * 200_000) - RESERVE_PRIMARY);
    expect(p.freshTailCount).toBe(getFreshTailCount(200_000));
    // The policy owns no gate message cap; the gate keeps its own per-row model.
    expect((p as unknown as Record<string, unknown>).gateMessageCap).toBeUndefined();
  });

  it('CLAMPS every number at zero — the cw<=20K negative-budget class becomes representable', () => {
    // A negative budget silently inverts the fresh-tail comparison; a clamped zero cannot.
    const p = contextWindowPolicy(15_000, MEASURED_PRIMARY);
    expect(p.assemblyBudgetTokens).toBe(0);
    expect(p.assemblyBudgetTokens).toBeGreaterThanOrEqual(0);

    for (const cw of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const q = contextWindowPolicy(cw, MEASURED_PRIMARY);
      expect(Number.isFinite(q.contextWindow)).toBe(true);
      expect(q.contextWindow).toBeGreaterThanOrEqual(0);
      expect(q.assemblyBudgetTokens).toBeGreaterThanOrEqual(0);
      expect(q.freshTailCount).toBeGreaterThan(0);
    }
  });

  it('keeps the fresh-tail ladder byte-identical to the one store.ts owned (FA-M3)', () => {
    expect(getFreshTailCount(200_000)).toBe(80);
    expect(getFreshTailCount(204_800)).toBe(80);
    expect(getFreshTailCount(128_000)).toBe(64);
    expect(getFreshTailCount(199_999)).toBe(64);
    expect(getFreshTailCount(32_000)).toBe(40);
    expect(getFreshTailCount(31_999)).toBe(24);
    expect(getFreshTailCount(4_096)).toBe(24);
  });

  it('is a pure function of the window — same window in, same numbers out', () => {
    expect(contextWindowPolicy(128_000, MEASURED_PRIMARY)).toEqual(contextWindowPolicy(128_000, MEASURED_PRIMARY));
  });
});

describe('the small-window floor — a loud failure, never a silent starvation', () => {
  it('throws when the system prompt alone exceeds the assembly budget', () => {
    // budget = 19,200 - (17,502 + 4,096) = 0 after clamping, so ANY system prompt is too big.
    const p = contextWindowPolicy(20_000, MEASURED_PRIMARY);
    expect(() => assertSystemPromptFits(7_022, p)).toThrow(SystemPromptTooLargeError);
    // The message must carry the numbers: the fix is always which number is wrong.
    try {
      assertSystemPromptFits(7_022, p);
    } catch (e) {
      expect(String((e as Error).message)).toContain('7022');
      expect(String((e as Error).message)).toContain('20000');
      // The reserve is one of the three numbers, so the message carries it too.
      expect(String((e as Error).message)).toContain(String(RESERVE_PRIMARY));
    }
  });

  it('does NOT throw for the windows the platform actually runs on', () => {
    // 7,022 tokens is the measured median size of the real system prompt.
    for (const cw of [32_000, 65_536, 128_000, 200_000, 204_800, 1_048_576]) {
      expect(() => assertSystemPromptFits(7_022, contextWindowPolicy(cw, MEASURED_PRIMARY))).not.toThrow();
    }
  });

  it('throws on the exact boundary + 1 and passes ON the boundary', () => {
    const p = contextWindowPolicy(200_000, MEASURED_PRIMARY);
    expect(() => assertSystemPromptFits(p.assemblyBudgetTokens, p)).not.toThrow();
    expect(() => assertSystemPromptFits(p.assemblyBudgetTokens + 1, p)).toThrow(SystemPromptTooLargeError);
  });
});
