// Importing agent/runtime.ts arms no sweep and holds no event loop open; the server's call to
// startRuntimeSweeps, after its boot reset, arms the two 5-minute sweeps, once.
import { describe, it, expect } from 'vitest';

interface Armed { ms: number | undefined; unrefd: boolean }

/** Records every interval armed while `body` runs, and clears each one afterwards. */
async function intervalsArmedDuring(body: () => unknown): Promise<Armed[]> {
  const armed: Armed[] = [];
  const timers: Array<ReturnType<typeof setInterval>> = [];
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = ((handler: TimerHandler, ms?: number, ...rest: unknown[]) => {
    const timer = (realSetInterval as (...a: never[]) => ReturnType<typeof setInterval>)(handler as never, ms as never, ...(rest as never[]));
    const record: Armed = { ms, unrefd: false };
    const realUnref = timer.unref?.bind(timer);
    (timer as { unref?: () => unknown }).unref = (): unknown => { record.unrefd = true; return realUnref?.(); };
    armed.push(record);
    timers.push(timer);
    return timer;
  }) as typeof globalThis.setInterval;
  try {
    await body();
  } finally {
    globalThis.setInterval = realSetInterval;
    for (const t of timers) clearInterval(t);
  }
  return armed;
}

const FIVE_MINUTES = 5 * 60 * 1000;
const armedByImport = await intervalsArmedDuring(() => import('../runtime.js'));

describe('agent/runtime.ts timers', () => {
  it('importing it arms no 5-minute sweep and no ref\'d interval, so no tick can run before the boot reset', () => {
    expect(armedByImport.filter((a) => a.ms === FIVE_MINUTES)).toEqual([]);
    expect(armedByImport.filter((a) => !a.unrefd)).toEqual([]);
  });

  it('startRuntimeSweeps arms both sweeps; a second call arms nothing', async () => {
    const rt = await import('../runtime.js');
    expect((await intervalsArmedDuring(() => rt.startRuntimeSweeps())).map((a) => a.ms)).toEqual([FIVE_MINUTES, FIVE_MINUTES]);
    expect(await intervalsArmedDuring(() => rt.startRuntimeSweeps())).toEqual([]);
  });
});
