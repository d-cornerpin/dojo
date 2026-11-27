// The exec clock bounds silence, not wall-clock work.
// A talkative command survives however long; a silent one is ended, and the reason says silence.

import { describe, it, expect, vi, afterEach } from 'vitest';

// Real children are spawned here, so the capability check must answer, not refuse.
vi.mock('../../effects/capability.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  requireAuthorized: () => ({ agentId: 'idle-bound-test-agent' }),
}));

import {
  runProcess,
} from '../process-run.js';
import { attachIdleBound, type WatchableChild } from '../../../child-idle-bound.js';

const audits: Array<{ target: string; status: string; detail: string }> = [];
const audit = (target: string, status: string, detail: string): void => {
  audits.push({ target, status, detail });
};

// Hand-driven child, shaped to WatchableChild, the only shape the clock reads.
function stubChild(): {
  child: WatchableChild;
  out(text: string): void;
  err(text: string): void;
  close(code: number, signal?: NodeJS.Signals): void;
  killed: () => NodeJS.Signals | null;
} {
  let outCb: ((c: Buffer | string) => void) | null = null;
  let errCb: ((c: Buffer | string) => void) | null = null;
  let closeCb: ((code: number | null, sig: NodeJS.Signals | null) => void) | null = null;
  let killedWith: NodeJS.Signals | null = null;
  const child: WatchableChild = {
    stdout: { setEncoding: () => undefined, on: (_e, cb) => { outCb = cb; return undefined; } },
    stderr: { setEncoding: () => undefined, on: (_e, cb) => { errCb = cb; return undefined; } },
    on: ((ev: string, cb: never) => {
      if (ev === 'close') closeCb = cb as never;
      return undefined;
    }) as WatchableChild['on'],
    kill: (sig) => { killedWith = sig ?? 'SIGTERM'; return undefined; },
  };
  return {
    child,
    out: (text) => outCb?.(text),
    err: (text) => errCb?.(text),
    // A real child that is SIGTERMed still emits `close`; the clock's verdict is written there.
    close: (code, signal) => closeCb?.(code, signal ?? null),
    killed: () => killedWith,
  };
}

// Runs a script through the real door the way the shell tool does.
async function shell(script: string, idleMs: number): Promise<string> {
  return runProcess({
    auditTarget: script,
    file: '/bin/sh',
    argv: ['-c', script],
    timeout: idleMs,
    cwd: null,
    note: null,
    audit: audit as never,
  });
}

describe('§1 a command that keeps talking is not killed for taking long', () => {
  it('THE RED: twenty ticks inside a 1-second bound keep a 20-second command alive', async () => {
    // Fake timers, so twenty 800ms ticks prove survival with no wall-clock race.
    vi.useFakeTimers();
    const k = stubChild();
    const run = attachIdleBound(k.child, { idleMs: 1_000, ceilingMs: 60 * 60_000 });

    for (let i = 1; i <= 20; i += 1) {
      await vi.advanceTimersByTimeAsync(800);   // inside the bound, every time
      k.out(`step ${i}\n`);
    }
    expect(k.killed(), 'a command that keeps talking is never killed').toBeNull();

    k.close(0);
    const { stdout } = await run;
    expect(stdout, 'the command ran to completion').toContain('step 20');
    expect(stdout, 'and nothing it printed on the way was lost').toContain('step 1');
  });

  it('output on STDERR counts as life too — a build that logs to stderr is not silence', async () => {
    // Writes on stderr re-arm the gap clock, exactly as writes on stdout do.
    vi.useFakeTimers();
    const k = stubChild();
    const run = attachIdleBound(k.child, { idleMs: 800, ceilingMs: 60 * 60_000 });

    for (let i = 1; i <= 12; i += 1) {
      await vi.advanceTimersByTimeAsync(600);
      k.err(`progress ${i}\n`);               // stderr only, the stream under test
    }
    expect(k.killed(), 'stderr writes re-arm the bound exactly as stdout writes do').toBeNull();

    k.out('done\n');
    k.close(0);
    const { stdout, stderr } = await run;
    expect(stdout).toContain('done');
    expect(stderr, 'every stderr chunk was collected too').toContain('progress 12');
  });

  it('CONTROL: the stub clock really can kill — silence past the bound still SIGTERMs', async () => {
    // Without this control the clauses above would pass against a clock that never fires.
    vi.useFakeTimers();
    const k = stubChild();
    const run = attachIdleBound(k.child, { idleMs: 1_000, ceilingMs: 60 * 60_000 });

    k.out('starting\n');
    await vi.advanceTimersByTimeAsync(1_500);   // past the bound, with nothing said

    expect(k.killed(), 'the bound fires on silence').toBe('SIGTERM');
    k.close(null as unknown as number, 'SIGTERM');
    const err = await run.catch((e: { message?: string }) => e);
    expect((err as { message?: string }).message, 'and names what it measured').toMatch(/no output for/i);
  });

  it('INTEGRATION: the real door spawns, streams and collects every chunk a child writes', async () => {
    // The half a stub cannot prove: runProcess really spawns, reads both streams, collects chunks.
    const out = await shell(
      'echo one; echo two 1>&2; echo three; exit 0',
      1_000,
    );

    expect(out, 'a real child ran and was not killed').not.toMatch(/SIGTERM|no output for/i);
    expect(out, 'stdout was collected').toContain('one');
    expect(out, 'and so was stderr, from the same real spawn').toContain('two');
    expect(out, 'every chunk, not just the first').toContain('three');
  }, 20_000);
});

// The fake clock is per-case; a leaked one would stall the real-child clauses below.
afterEach(() => { vi.useRealTimers(); });

describe('§2 a silent command is still killed, and the reason says so', () => {
  it('THE OTHER DIRECTION: no output for longer than the bound is still a SIGTERM', async () => {
    const out = await shell('sleep 5', 700);

    expect(out, 'a command that proves nothing is still ended').toMatch(/SIGTERM/i);
  }, 20_000);

  it('the kill is HONEST: it names SILENCE, not a work budget the command never had', async () => {
    const out = await shell('sleep 5', 700);

    expect(out, 'the exit reason states what was actually measured').toMatch(/no output for/i);
    expect(out, 'the misleading old phrasing is gone for this case').not.toMatch(/timed out after 0s/i);
  }, 20_000);

  it('a command that goes quiet AFTER talking is still killed on the gap', async () => {
    // Proves the re-arm is a gap and not a reprieve: output buys one more window, never immunity.
    const out = await shell('echo starting; sleep 5', 700);

    expect(out, 'the early output is still reported').toContain('starting');
    expect(out, 'but the silence that followed still ended it').toMatch(/no output for/i);
  }, 20_000);
});

describe('§3 controls — the bounds still exist and still bite', () => {
  it('CONTROL: a failing command still reports its exit code, not a timeout', async () => {
    const out = await shell('echo nope 1>&2; exit 3', 2_000);

    expect(out, 'an ordinary non-zero exit is unchanged').toMatch(/exit 3/);
    expect(out).not.toMatch(/no output for|SIGTERM/i);
  }, 20_000);

  it('CONTROL: a clean fast command is still just a clean fast command', async () => {
    const out = await shell('echo hello', 2_000);

    expect(out).toContain('hello');
    expect(out).not.toMatch(/SIGTERM|exit [1-9]/);
  }, 20_000);

});
