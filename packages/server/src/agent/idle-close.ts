// One idle clock per resource. The last user leaving starts the clock.
import { createLogger } from '../logger.js';

const log = createLogger('idle-close');
const holds = new Map<string, number>();
const closing = new Map<string, Promise<void>>();

const IDLE_CLOSE_MS = 10 * 60_000;
const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function stopIdleClock(key: string): void {
  const t = idleTimers.get(key);
  if (t) clearTimeout(t);
  idleTimers.delete(key);
}

export function startIdleClock(key: string, close: () => Promise<void>, idleMs = IDLE_CLOSE_MS): void {
  stopIdleClock(key);
  const t = setTimeout(() => {
    idleTimers.delete(key);
    const pending = Promise.resolve().then(close)
      .catch(error => { log.warn('Idle close failed', { key, error: String(error) }); })
      .finally(() => closing.delete(key));
    closing.set(key, pending);
  }, idleMs);
  if (typeof t.unref === 'function') t.unref();
  idleTimers.set(key, t);
}

/** Take a claim now and return its once-only release. */
export function hold(key: string, idleMs: number, close: () => Promise<void>): () => void {
  stopIdleClock(key);
  holds.set(key, (holds.get(key) ?? 0) + 1);
  let open = true;
  return () => {
    if (!open) return;
    open = false;
    const left = holds.get(key)! - 1;
    if (left) holds.set(key, left);
    else {
      holds.delete(key);
      startIdleClock(key, close, idleMs);
    }
  };
}

/** Wait for an earlier close before using the resource, releasing even on failure. */
export async function held<T>(key: string, idleMs: number, close: () => Promise<void>, run: () => Promise<T>): Promise<T> {
  const release = hold(key, idleMs, close);
  try {
    await closing.get(key);
    return await run();
  } finally {
    release();
  }
}
