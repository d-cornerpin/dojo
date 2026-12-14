// An idle clock per key: a resource with no use for 10 minutes is closed (the next use opens a new one).

const IDLE_CLOSE_MS = 10 * 60_000;
const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function stopIdleClock(key: string): void {
  const t = idleTimers.get(key);
  if (t) clearTimeout(t);
  idleTimers.delete(key);
}

export function startIdleClock(key: string, close: () => Promise<void>): void {
  stopIdleClock(key);
  const t = setTimeout(() => {
    idleTimers.delete(key);
    close().catch(() => {});
  }, IDLE_CLOSE_MS);
  if (typeof t.unref === 'function') t.unref();
  idleTimers.set(key, t);
}
