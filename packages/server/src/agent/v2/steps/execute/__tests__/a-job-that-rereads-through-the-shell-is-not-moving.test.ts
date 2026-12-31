// On a job's own turns a command that brings back what it already gave this job does not count as the job moving. Every
// command still runs and its result comes back whole: only the count of new work differs.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ToolCall } from '@dojo/shared';

vi.mock('../../../../../db/connection.js', async () => (await import('./helpers/stop-scenario.js')).connectionMock());
vi.mock('../../../../../gateway/ws.js', async () => (await import('./helpers/stop-scenario.js')).broadcastMock());
vi.mock('../../../../permissions.js', async () => (await import('./helpers/stop-scenario.js')).permissionsMock());
vi.mock('../../../../../services/presence.js', async () => (await import('./helpers/stop-scenario.js')).presenceMock());
vi.mock('../../../../tools/index.js', async () => (await import('./helpers/stop-scenario.js')).toolsMock(await vi.importActual('../../../../tools/index.js')));
vi.mock('../../../attempt-record.js', async (orig) => (await import('./helpers/stop-scenario.js')).attemptRecordMock(await orig()));

import { runExecute } from '../index.js';
import { forgetRepeats, freshResults } from '../../../repeat-rule.js';
import { call, ctxFor, executeToolSpy, freshState, resetStopScenario } from './helpers/stop-scenario.js';

const AGENT = 'reader';
const shell = (script: string): ToolCall => call('shell', { script });
const exec = (...argv: string[]): ToolCall => call('exec', { argv });
type Turn = { job?: string | null; calls: ToolCall[]; out?: string };

/** Runs one turn per entry; the new work each counted, and what the agent was shown. */
async function run(turns: Turn[]): Promise<{ moved: number[]; shown: string[] }> {
  const moved: number[] = [];
  const shown: string[] = [];
  for (const [i, { job = 'job-1', calls, out }] of turns.entries()) {
    executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) =>
      ({ toolCallId: tc.id, name: tc.name, content: out ?? `stdout:\n${JSON.stringify(tc.arguments)}`, isError: false }));
    const ctx = ctxFor(AGENT, calls);
    Object.assign(ctx.turnCtx, { turnNumber: 7 + i, servedJob: job });
    const { state } = await runExecute(freshState(AGENT), { ...ctx, turnNumber: 7 + i });
    moved.push(freshResults(AGENT, ctx.turnCtx));
    shown.push(...state.toolResults.map((r) => r.content ?? ''));
  }
  return { moved, shown };
}

beforeEach(() => { resetStopScenario(); forgetRepeats(AGENT); });
afterEach(resetStopScenario);

describe('a job that rereads through the shell', () => {
  it.each([
    ['shell', shell('cat A'), shell('cat B')],
    ['exec', exec('cat', 'A'), exec('cat', 'B')],
  ])('%s of A, B, A, B: only the first two move the job, and all four run and answer whole', async (_n, a, b) => {
    const { moved, shown } = await run([a, b, a, b].map((c) => ({ calls: [c] })));
    expect(moved).toEqual([1, 1, 0, 0]);
    expect(executeToolSpy).toHaveBeenCalledTimes(4);
    expect(shown).toEqual([a, b, a, b].map((c) => `stdout:\n${JSON.stringify(c.arguments)}`));
  });

  it('a file written in between moves the job, by the file tool or by a command that prints nothing', async () => {
    const written: Turn = { calls: [shell('echo x >> notes')], out: '(command completed with no output)' };
    const file: Turn = { calls: [call('file_write', { path: 'notes', content: 'x' })], out: 'Written.' };
    const { moved } = await run([{ calls: [shell('cat A')] }, written, { calls: [shell('cat A')] }, written, file, { calls: [shell('cat A')] }, file]);
    expect(moved).toEqual([1, 1, 0, 1, 1, 0, 1]);
  });

  it('a build log that grows moves the job', async () => {
    const { moved } = await run(['step 1', 'step 2', 'step 3'].map((out) => ({ calls: [shell('tail build.log')], out })));
    expect(moved).toEqual([1, 1, 1]);
  });

  it('a chat between two job turns keeps the job\'s memory, and what the chat reads is not the job\'s', async () => {
    const a = { calls: [shell('cat A')] };
    const b = { calls: [shell('cat B')] };
    const { moved } = await run([a, b, { job: null, calls: [shell('cat C')] }, { calls: [shell('date')] }, a, b, { calls: [shell('cat C')] }]);
    expect(moved).toEqual([1, 1, 1, 1, 0, 0, 1]);
  });

  it('a job\'s first turn knows the reads of the turn that opened it, and another job starts with none', async () => {
    const a = [shell('cat A')];
    const pause = [shell('date')];
    const { moved } = await run([{ job: null, calls: a }, { calls: pause }, { calls: a }, { job: 'job-2', calls: pause }, { job: 'job-2', calls: a }]);
    expect(moved).toEqual([1, 1, 0, 1, 1]);
  });
});
