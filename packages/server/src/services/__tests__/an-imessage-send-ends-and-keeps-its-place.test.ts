// ════════════════════════════════════════════════════════════════════════════════════════
// v3.5 E19b fix round 1 — AN iMESSAGE SEND ALWAYS ENDS, KEEPS ITS PLACE, AND SAYS WHAT HAPPENED.
//
// When the sends were synchronous they ran one at a time by accident, and a stuck one held the
// server. Async sends lost both properties quietly:
//   • two owner notices fired seconds apart ran as parallel `imsg` processes and could reach the
//     phone out of order — sends go one at a time again, in the order they were asked for;
//   • a send that outlived its bound got SIGTERM only, so a program that ignored it left the send
//     (and a fire-and-forget owner notice) pending for ever — the group now gets SIGKILL after it;
//   • the Stop waiter leaked when `spawn` itself threw;
//   • a send the owner's Stop prevented from STARTING was recorded "may already have gone out".
//
// Real processes, but only stand-ins: a stand-in `imsg` planted where the bridge looks for one
// (the test home's `.dojo/bin`). The real programs are refused suite-wide (vitest.test-nets.cjs);
// the first check below re-asserts that before anything sends.
// ════════════════════════════════════════════════════════════════════════════════════════

import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { plantImsg } from './imsg-stand-in.js';
import { stopWaiterCount } from '../../agent/stop-waiters.js';
import { stoppedAgents } from '../../agent/shared-state.js';
import { runMessagesProgram } from '../imessage-run.js';
import { sendIMessage } from '../imessage-bridge.js';

const AGENT = 'agent-e19b-r1';
const OWNER = '+12025550198';
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'e19b-r1-'));
const LOG = path.join(SCRATCH, 'sent');
const PIDS = path.join(SCRATCH, 'pids');

beforeAll(() => {
  expect(() => childProcess.execFileSync('/opt/homebrew/bin/imsg', ['--help']), 'the iMessage net is in')
    .toThrow(/TEST NET: a test tried to run the real iMessage program/);
  runMigrations();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
  // The stand-in: a text containing "slow" takes half a second, "hang" never ends, "crash" dies at start.
  plantImsg('case "$*" in *slow*) sleep 0.5;; *hang*) echo $$ >> "$E19B_PIDS"; while :; do sleep 1; done;; *crash*) echo imsg >> "$E19B_LOG"; exit 133;; esac\necho "$5" >> "$E19B_LOG"');
  fs.mkdirSync(path.join(SCRATCH, 'bin'));
  fs.writeFileSync(path.join(SCRATCH, 'bin', 'osascript'), '#!/bin/sh\necho applescript >> "$E19B_LOG"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(SCRATCH, 'deaf'), '#!/bin/sh\ntrap "" TERM\necho $$ >> "$E19B_PIDS"\nwhile :; do sleep 1; done\n', { mode: 0o755 });
  process.env.E19B_LOG = LOG;
  process.env.E19B_PIDS = PIDS;
});

afterEach(() => {
  stoppedAgents.delete(AGENT);
  try { for (const pid of fs.readFileSync(PIDS, 'utf8').trim().split('\n').filter(Boolean).map(Number)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } } catch { /* none */ }
  for (const f of [LOG, PIDS]) fs.rmSync(f, { force: true });
});
afterAll(() => { fs.rmSync(SCRATCH, { recursive: true, force: true }); });

const lastRow = (): { outcome: string; detail: string | null } | undefined => getDb().prepare(
  "SELECT outcome, detail FROM deliveries WHERE channel = 'imessage' ORDER BY rowid DESC LIMIT 1",
).get() as { outcome: string; detail: string | null } | undefined;
const realSetTimeout = globalThis.setTimeout;   // captured before any test fakes timers
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe('E19b fix round 1 — an iMessage send ends, keeps its place, and says what happened', () => {
  it('two sends asked for in order arrive in order, even when the first is slow', async () => {
    await Promise.all([sendIMessage(OWNER, 'first, slow'), sendIMessage(OWNER, 'second')]);
    expect(fs.readFileSync(LOG, 'utf8').trim().split('\n')).toEqual(['first, slow', 'second']);
  });

  it('a send that ignores SIGTERM at its bound is killed, so it never stays pending', async () => {
    // The bound runs from the spawn, so on a loaded box a real 200 ms can pass before the stand-in has
    // installed its SIGTERM trap, and the SIGTERM then just kills it. The test advances the clock itself,
    // and only once the program has announced (after its trap) that it is deaf.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const run = runMessagesProgram(path.join(SCRATCH, 'deaf'), [], { timeout: 200 });
      const rejection = run.then(() => null, (e: unknown) => e);
      const pidWritten = (): boolean => { try { return /^\d+\n/.test(fs.readFileSync(PIDS, 'utf8')); } catch { return false; } }; // an empty file would read as 0, the test's own process group
      for (let i = 0; i < 1_000 && !pidWritten(); i++) await new Promise<void>((r) => realSetTimeout(r, 10));
      const pid = Number(fs.readFileSync(PIDS, 'utf8').trim());
      await vi.advanceTimersByTimeAsync(200);                     // the bound fires: SIGTERM, ignored
      expect(alive(pid), 'the deaf program outlives its SIGTERM').toBe(true);
      await vi.advanceTimersByTimeAsync(3_000);                   // the grace passes: SIGKILL
      expect(String(await rejection), 'ended by its bound, not left hanging').toMatch(/timed out after 200 ms/);
      expect(alive(pid), 'the deaf program is gone').toBe(false);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('when spawn itself throws, the Stop waiter it opened is released', async () => {
    await expect(runMessagesProgram('stand\0in', [], { timeout: 1_000, agentId: AGENT })).rejects.toThrow();
    expect(stopWaiterCount(AGENT)).toBe(0);
  });

  it('a send the Stop prevented from starting is recorded as not sent, not as "may have gone out"', async () => {
    stoppedAgents.add(AGENT);
    expect(await sendIMessage(OWNER, 'never started', { agentId: AGENT })).toBe(false);
    expect(fs.existsSync(LOG), 'the program never ran').toBe(false);
    expect(lastRow()?.outcome).toBe('failed');
    expect(lastRow()?.detail ?? '').toMatch(/not sent/);
    expect(lastRow()?.detail ?? '').not.toMatch(/may already have gone out/);
  });

  it('a text whose imsg send timed out is not sent again by AppleScript', async () => {
    vi.stubEnv('PATH', `${path.join(SCRATCH, 'bin')}:${process.env.PATH}`);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Each hang try announces itself by pid, so the test can see the helper run again after every wait.
    const pidsWritten = (): number => { try { return fs.readFileSync(PIDS, 'utf8').trim().split('\n').filter(Boolean).length; } catch { return 0; } };
    const awaitPids = async (n: number): Promise<void> => {
      for (let i = 0; i < 1_000 && pidsWritten() < n; i++) await new Promise<void>((r) => realSetTimeout(r, 10));
      expect(pidsWritten(), `the stand-in announced try ${n}`).toBe(n);
    };
    // The bound and the minute's wait it arms are plain timers, but the stand-in's death lands on the real
    // event loop before the wait is armed: step the fake clock in slices with the real loop between them, so
    // a wait armed late still passes. Each pass moves one try's bound and the minute that follows it.
    const tryEndsAndMinutePasses = async (): Promise<void> => {
      for (let stepped = 0; stepped < 12; stepped++) {
        await vi.advanceTimersByTimeAsync(10_000);
        await new Promise<void>((r) => realSetTimeout(r, 10));
      }
    };
    try {
      const sent = sendIMessage(OWNER, 'hang here');
      await awaitPids(1);                                  // the first try runs and hangs
      await tryEndsAndMinutePasses();                      // its bound ends it: the text may already have gone
      await awaitPids(2);                                  // Messages has not got it, so a second try runs
      await tryEndsAndMinutePasses();                      // the second time-out, and the minute before a third
      await awaitPids(3);
      await tryEndsAndMinutePasses();                      // the third time-out: the owner is told once, and that is all
      expect(await sent).toBe(false);
      expect(fs.existsSync(LOG), 'AppleScript never ran').toBe(false);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it('a text whose imsg crashed at start is sent once by AppleScript', async () => {
    vi.stubEnv('PATH', `${path.join(SCRATCH, 'bin')}:${process.env.PATH}`);
    try {
      expect(await sendIMessage(OWNER, 'crash here')).toBe(true);
      expect(fs.readFileSync(LOG, 'utf8').trim().split('\n')).toEqual(['imsg', 'applescript']);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
