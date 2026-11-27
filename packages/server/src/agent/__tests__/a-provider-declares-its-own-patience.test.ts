// A provider may declare its own first-chunk and idle stream timeouts, and a declaration
// is honoured verbatim; null, missing, or incoherent stored values fall back to the defaults.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  makeStreamWatchdog,
  STREAM_FIRST_CHUNK_TIMEOUT_MS,
  STREAM_IDLE_TIMEOUT_MS,
} from '../model.js';
import {
  resolveStreamPatience,
  STREAM_PATIENCE_MIN_MS,
  STREAM_PATIENCE_MAX_MS,
} from '../stream-patience.js';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('T64b — what HEAD bounded a stream by, pinned', () => {
  it('t64b-red-1: the two constants are the numbers the owner ran into', () => {
    expect(STREAM_FIRST_CHUNK_TIMEOUT_MS).toBe(90_000);
    expect(STREAM_IDLE_TIMEOUT_MS).toBe(60_000);
  });

  it('t64b-red-2: a provider that declares nothing gets exactly those two numbers', () => {
    expect(resolveStreamPatience({ firstChunkTimeoutMs: null, streamIdleTimeoutMs: null }))
      .toMatchObject({ firstChunkMs: STREAM_FIRST_CHUNK_TIMEOUT_MS, idleMs: STREAM_IDLE_TIMEOUT_MS });
  });
});

describe('T64b — the declaration is the knob', () => {
  it('a declared first-chunk bound is honoured verbatim', () => {
    expect(resolveStreamPatience({ firstChunkTimeoutMs: 600_000, streamIdleTimeoutMs: null }))
      .toMatchObject({ firstChunkMs: 600_000, idleMs: STREAM_IDLE_TIMEOUT_MS });
  });

  it('a declared idle bound is honoured verbatim, and says nothing about the first', () => {
    expect(resolveStreamPatience({ firstChunkTimeoutMs: null, streamIdleTimeoutMs: 300_000 }))
      .toMatchObject({ firstChunkMs: STREAM_FIRST_CHUNK_TIMEOUT_MS, idleMs: 300_000 });
  });

  it('both declared are both honoured', () => {
    expect(resolveStreamPatience({ firstChunkTimeoutMs: 420_000, streamIdleTimeoutMs: 120_000 }))
      .toMatchObject({ firstChunkMs: 420_000, idleMs: 120_000 });
  });

  it('the exact bounds are legal on both ends', () => {
    expect(resolveStreamPatience({
      firstChunkTimeoutMs: STREAM_PATIENCE_MIN_MS,
      streamIdleTimeoutMs: STREAM_PATIENCE_MAX_MS,
    })).toMatchObject({ firstChunkMs: STREAM_PATIENCE_MIN_MS, idleMs: STREAM_PATIENCE_MAX_MS });
  });

  it('the bounds are the pair the plan named: ten seconds to thirty minutes', () => {
    expect(STREAM_PATIENCE_MIN_MS).toBe(10_000);
    expect(STREAM_PATIENCE_MAX_MS).toBe(30 * 60_000);
  });
});

describe('T64b — a stored value that is not a coherent bound is not a declaration', () => {
  const junk: Array<[string, unknown]> = [
    ['zero', 0],
    ['negative', -1],
    ['fractional', 1_500.5],
    ['above the ceiling', STREAM_PATIENCE_MAX_MS + 1],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a string', '600000'],
    ['undefined', undefined],
  ];

  for (const [label, value] of junk) {
    it(`${label} falls back to the default and never throws`, () => {
      expect(resolveStreamPatience({
        firstChunkTimeoutMs: value as number | null,
        streamIdleTimeoutMs: value as number | null,
      })).toMatchObject({ firstChunkMs: STREAM_FIRST_CHUNK_TIMEOUT_MS, idleMs: STREAM_IDLE_TIMEOUT_MS });
    });
  }

  it('a whole missing row resolves to the defaults', () => {
    expect(resolveStreamPatience(undefined))
      .toMatchObject({ firstChunkMs: STREAM_FIRST_CHUNK_TIMEOUT_MS, idleMs: STREAM_IDLE_TIMEOUT_MS });
  });

  it('one junk field does not poison the other', () => {
    expect(resolveStreamPatience({ firstChunkTimeoutMs: -5, streamIdleTimeoutMs: 200_000 }))
      .toMatchObject({ firstChunkMs: STREAM_FIRST_CHUNK_TIMEOUT_MS, idleMs: 200_000 });
  });

  it('a sub-floor bound IS honoured by the reader — the floor is the door\'s rule, not this one', () => {
    // Coherent and reversible, and a row holds a sub-floor value only because something set it.
    expect(resolveStreamPatience({
      firstChunkTimeoutMs: STREAM_PATIENCE_MIN_MS - 1,
      streamIdleTimeoutMs: 300,
    })).toMatchObject({ firstChunkMs: STREAM_PATIENCE_MIN_MS - 1, idleMs: 300 });
  });
});

// On a fake clock the watchdog fires past its bound and stays silent inside it.
describe('T64b — the resolved numbers are what the watchdog is armed with', () => {
  // Fake timers are installed per case so a leaked one cannot freeze the real-network clauses.
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  // Bounds scaled down so a suite can wait on them; the watchdog logic under test is unchanged.
  const STANDING = 200;
  const DECLARED = 1_400;

  it('the standing bound fires when the first token is late', async () => {
    const w = makeStreamWatchdog(undefined, STANDING, STANDING);
    await vi.advanceTimersByTimeAsync(700);
    expect(w.timedOut()).toBe(true);
    w.finish();
  });

  it('a longer declared bound carries the same wait through', async () => {
    const w = makeStreamWatchdog(undefined, DECLARED, STANDING);
    await vi.advanceTimersByTimeAsync(700);
    expect(w.timedOut()).toBe(false);
    expect(w.signal.aborted).toBe(false);
    w.finish();
  });

  it('a declared first-chunk bound does not extend the idle bound', async () => {
    // contentStarted switches the governing bound to the idle one, so 700 now crosses it.
    const w = makeStreamWatchdog(undefined, DECLARED, STANDING);
    w.bump();
    w.contentStarted();
    await vi.advanceTimersByTimeAsync(700);
    expect(w.timedOut()).toBe(true);
    expect(w.firstChunkTimedOut()).toBe(false);
    w.finish();
  });

  it('and a content-free frame does NOT end the declared prompt-processing grant', async () => {
    // Bumping without content keeps the declared first-chunk bound, so 700 stays inside it.
    const w = makeStreamWatchdog(undefined, DECLARED, STANDING);
    w.bump();
    await vi.advanceTimersByTimeAsync(700);
    expect(w.timedOut()).toBe(false);
    w.finish();
  });
});
