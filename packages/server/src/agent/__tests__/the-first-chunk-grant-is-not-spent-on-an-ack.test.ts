// An ack frame must not spend the first-chunk grant; once real content arrives, the idle bound rules.
// A declared first-chunk timeout reports its own phrase, so the cold-restart retry does not collect it.

import { describe, it, expect } from 'vitest';
import {
  makeStreamWatchdog,
  streamTimeoutPhrase,
  STREAM_IDLE_TIMEOUT_ERROR,
  STREAM_FIRST_CHUNK_TIMEOUT_ERROR,
} from '../model.js';
import { resolveStreamPatience, STREAM_FIRST_CHUNK_TIMEOUT_MS, STREAM_IDLE_TIMEOUT_MS } from '../stream-patience.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Same shape as production bounds (a big first-chunk grant, a small idle bound), scaled to run fast.
const FIRST_CHUNK = 400;
const IDLE = 80;

describe('T72b/2 — a content-free frame does not spend the first-chunk grant', () => {
  it('THE DEFECT: an ack frame must not collapse the first-chunk bound to the idle bound', async () => {
    const w = makeStreamWatchdog(undefined, FIRST_CHUNK, IDLE);
    // The ack frame: `delta: {"role":"assistant"}`. The consume loop bumps on it.
    w.bump();
    // Past the idle bound, still inside the first-chunk grant: the machine is still prefilling.
    await sleep(IDLE * 2.5);

    expect(w.timedOut()).toBe(false);
    w.finish();
  });

  it('the grant is still BOUNDED — the first-chunk bound itself does fire', async () => {
    const w = makeStreamWatchdog(undefined, IDLE * 2, IDLE);
    w.bump();
    w.bump();
    await sleep(IDLE * 4);
    expect(w.timedOut()).toBe(true);
    expect(w.firstChunkTimedOut()).toBe(true);
    w.finish();
  });

  it('once content has actually arrived, the idle bound takes over (the dead-connection detector survives)', async () => {
    const w = makeStreamWatchdog(undefined, FIRST_CHUNK, IDLE);
    w.bump();
    w.contentStarted();
    await sleep(IDLE * 2.5);

    expect(w.timedOut()).toBe(true);
    expect(w.firstChunkTimedOut()).toBe(false);
    w.finish();
  });

  it('CONTROL — a healthy stream that keeps emitting is never cut', async () => {
    const w = makeStreamWatchdog(undefined, FIRST_CHUNK, IDLE);
    w.bump();
    w.contentStarted();
    for (let i = 0; i < 6; i++) {
      await sleep(IDLE / 2);
      w.bump();
    }
    expect(w.timedOut()).toBe(false);
    w.finish();
  });

  it('CONTROL — a user stop is still not a watchdog timeout', async () => {
    const external = new AbortController();
    const w = makeStreamWatchdog(external.signal, FIRST_CHUNK, IDLE);
    external.abort();
    expect(w.signal.aborted).toBe(true);
    expect(w.timedOut()).toBe(false);
    expect(w.firstChunkTimedOut()).toBe(false);
    w.finish();
  });
});

describe('T72b/2 — a declared first-chunk timeout does not collect the cold-restart retry', () => {
  const declared = resolveStreamPatience({ firstChunkTimeoutMs: 600_000, streamIdleTimeoutMs: null });
  const undeclared = resolveStreamPatience({ firstChunkTimeoutMs: null, streamIdleTimeoutMs: null });

  it('resolveStreamPatience reports whether the first-chunk bound was DECLARED', () => {
    expect(declared.firstChunkDeclared).toBe(true);
    expect(declared.firstChunkMs).toBe(600_000);
    expect(undeclared.firstChunkDeclared).toBe(false);
    expect(undeclared.firstChunkMs).toBe(STREAM_FIRST_CHUNK_TIMEOUT_MS);
    // Declaring one bound says nothing about the other: the idle bound keeps its default.
    expect(declared.idleMs).toBe(STREAM_IDLE_TIMEOUT_MS);
  });

  it('an incoherent stored value is not a declaration', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, '200000' as unknown as number, 31 * 60_000]) {
      const p = resolveStreamPatience({ firstChunkTimeoutMs: bad as number, streamIdleTimeoutMs: null });
      expect(p.firstChunkDeclared).toBe(false);
      expect(p.firstChunkMs).toBe(STREAM_FIRST_CHUNK_TIMEOUT_MS);
    }
  });

  it('THE DEFECT: a declared first-chunk timeout throws its OWN phrase, which the loop does not retry', async () => {
    const w = makeStreamWatchdog(undefined, IDLE, IDLE * 8);
    await sleep(IDLE * 3);
    expect(w.firstChunkTimedOut()).toBe(true);

    const phrase = streamTimeoutPhrase(w, declared);
    expect(phrase).toBe(STREAM_FIRST_CHUNK_TIMEOUT_ERROR);
    // The loop retries on the idle phrase; this phrase must not contain it.
    expect(phrase).not.toContain(STREAM_IDLE_TIMEOUT_ERROR);
    w.finish();
  });

  it('CONTROL — a provider that declared NOTHING keeps today\'s retry exactly', async () => {
    const w = makeStreamWatchdog(undefined, IDLE, IDLE * 8);
    await sleep(IDLE * 3);
    expect(w.firstChunkTimedOut()).toBe(true);
    expect(streamTimeoutPhrase(w, undeclared)).toBe(STREAM_IDLE_TIMEOUT_ERROR);
    w.finish();
  });

  it('CONTROL — a mid-answer stall keeps the retryable phrase even with patience declared', async () => {
    const w = makeStreamWatchdog(undefined, IDLE * 8, IDLE);
    w.contentStarted();
    await sleep(IDLE * 3);
    expect(w.timedOut()).toBe(true);
    expect(w.firstChunkTimedOut()).toBe(false);
    expect(streamTimeoutPhrase(w, declared)).toBe(STREAM_IDLE_TIMEOUT_ERROR);
    w.finish();
  });
});
