// Idle deadlines for a streamed response body: it has no `content-length`, so liveness is "did another chunk
// arrive", not bytes promised (sibling of `transfer-deadline.ts`; the `makeStreamWatchdog` shape applied to `fetch`).
// Three bounds: firstByteMs (a server slow to START), idleMs (re-armed on every chunk) and ceilingMs (never re-arms,
// so a sender dribbling a byte a minute cannot hold it open).

export interface IdleStreamOptions {
  firstByteMs: number;
  idleMs: number;
  ceilingMs: number;
}

/** Which of the three bounds cut the stream. */
export type IdleStreamBound = 'first-byte' | 'idle' | 'ceiling';

export interface IdleStreamDeadline {
  signal: AbortSignal;
  /** A chunk arrived: re-arm the idle bound. Safe to call after settling. */
  bump(): void;
  /** Settle: clear both timers. Safe to call twice. */
  done(): void;
  /** The bound that aborted the stream, or null when none did. */
  fired(): IdleStreamBound | null;
}

export function idleStreamDeadline(opts: IdleStreamOptions): IdleStreamDeadline {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let settled = false;
  let cutBy: IdleStreamBound | null = null;

  const cut = (bound: IdleStreamBound): void => {
    cutBy ??= bound;
    controller.abort();
  };

  const arm = (ms: number, bound: IdleStreamBound): void => {
    if (settled) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => cut(bound), ms);
    timer.unref?.();
  };

  const ceilingTimer = setTimeout(() => cut('ceiling'), opts.ceilingMs);
  ceilingTimer.unref?.();

  arm(opts.firstByteMs, 'first-byte');

  return {
    signal: controller.signal,
    bump: (): void => { arm(opts.idleMs, 'idle'); },
    done: (): void => {
      settled = true;
      if (timer) { clearTimeout(timer); timer = null; }
      clearTimeout(ceilingTimer);
    },
    fired: () => cutBy,
  };
}
