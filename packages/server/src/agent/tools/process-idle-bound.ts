// The toolbox's process door under an output-idle bound; the clock itself lives in `child-idle-bound.ts`.

import { spawnAuthorized } from '../effects/proc.js';
import { signalProcessTree } from '../effects/proc-tree.js';
import { attachIdleBound, type ChildRunFailure, type WatchableChild } from '../../child-idle-bound.js';

export type { ChildRunFailure };

/** How much of an unfinished line a watcher holds; past it the piece is reported and only its end is kept. */
const WATCHED_LINE_CHARS = 8_192;

/** Capability-gated spawn; rejects with an `execFile`-shaped error, one failure shape for callers. */
export async function runWithIdleBound(
  file: string, argv: readonly string[],
  opts: { idleMs: number; ceilingMs?: number; cwd?: string; env?: Record<string, string>; onSpawn?: (pid: number) => void; onLine?: (line: string) => void },
): Promise<{ stdout: string; stderr: string }> {
  const child = spawnAuthorized(file, argv, opts.cwd || opts.env ? { cwd: opts.cwd, env: opts.env } : undefined);
  if (child.pid !== undefined) opts.onSpawn?.(child.pid);   // the handle the hand-off needs
  // A line watcher: each complete line as it is written, without ending the command; the idle bound's listeners stay.
  if (opts.onLine) {
    const watch = opts.onLine;   // narrowed once; a data callback cannot re-narrow a property
    const onLine = (line: string): void => { try { watch(line); } catch { /* a watcher never breaks the command */ } };
    const report = (stream: typeof child.stdout): void => {
      let tail = '';   // this stream's unfinished last line, kept between writes
      stream.on('data', (chunk: Buffer | string) => {
        tail += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        const lines = tail.split('\n'); tail = lines.pop() ?? '';   // the last piece is unfinished, not a line
        lines.forEach(onLine);
        // The end stays, so a word cut between two pieces is still seen whole.
        if (tail.length > WATCHED_LINE_CHARS) { onLine(tail); tail = tail.slice(-WATCHED_LINE_CHARS / 2); }
      });
    };
    report(child.stdout);
    report(child.stderr);
  }
  // Kill the WHOLE tree: a background job left alive would hold the pipe and the run would never return.
  const tree: WatchableChild = {
    stdout: child.stdout,
    stderr: child.stderr,
    on: ((ev: string, cb: (...a: unknown[]) => void) => child.on(ev, cb)) as WatchableChild['on'],
    kill: (signal) => signalProcessTree(child, signal ?? 'SIGTERM'),
  };
  return attachIdleBound(tree, { idleMs: opts.idleMs, ...(opts.ceilingMs !== undefined ? { ceilingMs: opts.ceilingMs } : {}) });
}
