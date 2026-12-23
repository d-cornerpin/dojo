// Stop ends a turn whose tool call never answers: the turn ends now, cancelled, and the turn
// record says the owner stopped it. The shared set-up lives in ./helpers/stop-scenario.ts.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ToolCall } from '@dojo/shared';
import { runExecute, type ExecuteOutcome } from '../index.js';
import { stopWaiterCount } from '../../../../stop-waiters.js';
import * as shared from '../../../../shared-state.js';
import {
  broadcasts, call, ctxFor, executeToolSpy, freshState, pressStop, recordToolOutcomeSpy,
  resetStopScenario, tick, TOO_LONG, wedged, within,
} from './helpers/stop-scenario.js';

vi.mock('../../../../../db/connection.js', async () => (await import('./helpers/stop-scenario.js')).connectionMock());
vi.mock('../../../../../gateway/ws.js', async () => (await import('./helpers/stop-scenario.js')).broadcastMock());
vi.mock('../../../../permissions.js', async () => (await import('./helpers/stop-scenario.js')).permissionsMock());
vi.mock('../../../../../services/presence.js', async () => (await import('./helpers/stop-scenario.js')).presenceMock());
vi.mock('../../../../tools/index.js', async () => (await import('./helpers/stop-scenario.js')).toolsMock(await vi.importActual('../../../../tools/index.js')));
vi.mock('../../../attempt-record.js', async (orig) => (await import('./helpers/stop-scenario.js')).attemptRecordMock(await orig()));
// Importing the stop door must not pull the turn driver (it has a module-init cycle).
vi.mock('../../../loop.js', async () => (await import('./helpers/stop-scenario.js')).loopMock());

const AGENT = 't203-agent';

beforeEach(resetStopScenario);
afterEach(resetStopScenario);

describe('t203: Stop ends a turn whose tool call is stuck', () => {
  it('THE RED: a tool that never answers — Stop ends the turn now, Cancelled, and the turn says the owner stopped it', async () => {
    const hang = wedged();
    executeToolSpy.mockImplementation(() => hang.promise);
    const tc = call('shell', { script: 'sleep 600' });

    const turn = runExecute(freshState(AGENT), ctxFor(AGENT, [tc]));
    await tick();
    await pressStop(AGENT);

    const out = await within(1500, turn);
    expect(out, 'the turn is still holding on the stuck tool after Stop').not.toBe(TOO_LONG);
    const o = out as ExecuteOutcome;
    expect(o.directive).toBe('exit');
    expect((o as { reason: string }).reason).toBe('stopped-mid-batch');
    // WHO ENDED IT: the turn record's engine-cut latch names the stop.
    expect(o.state.engineCutExit).toBe('stop');
    const slot = o.state.toolResults.find((r) => r.toolCallId === tc.id);
    expect(slot?.isError).toBe(true);
    expect(slot?.content).toMatch(/^Stopped by the owner while it was running\./);
    // The dashboard's tool card is closed, not left spinning.
    expect(broadcasts.some((b) => b.type === 'chat:tool_result' && b.tool === 'shell'
      && String(b.result).startsWith('Stopped by the owner while it was running'))).toBe(true);
  });

  it('a parallel batch with one stuck call and one finished call: the finished result is KEPT', async () => {
    const hang = wedged();
    executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) =>
      tc.name === 'web_search' ? hang.promise : { toolCallId: tc.id, name: tc.name, content: 'file body', isError: false });
    const done = call('file_read', { path: 'a.txt' });
    const stuck = call('web_search', { query: 'q' });

    const turn = runExecute(freshState(AGENT), ctxFor(AGENT, [done, stuck]));
    await tick();
    await pressStop(AGENT);

    const out = await within(1500, turn);
    expect(out).not.toBe(TOO_LONG);
    const o = out as ExecuteOutcome;
    expect(o.directive).toBe('exit');
    const kept = o.state.toolResults.find((r) => r.toolCallId === done.id);
    expect(kept?.content).toContain('file body');
    expect(kept?.isError).toBe(false);
    const cut = o.state.toolResults.find((r) => r.toolCallId === stuck.id);
    expect(cut?.content).toMatch(/^Stopped by the owner while it was running\./);
  });

  it('the abandoned call\'s LATE result is never applied to the turn, and records no success', async () => {
    const hang = wedged();
    executeToolSpy.mockImplementation(() => hang.promise);
    const tc = call('file_write', { path: 'x.txt', content: 'y' });

    const turn = runExecute(freshState(AGENT), ctxFor(AGENT, [tc]));
    await tick();
    await pressStop(AGENT);
    const o = (await within(1500, turn)) as ExecuteOutcome;
    expect(o).not.toBe(TOO_LONG);

    hang.settle({ toolCallId: tc.id, name: tc.name, content: 'written', isError: false });
    await tick();
    const slot = o.state.toolResults.filter((r) => r.toolCallId === tc.id);
    expect(slot).toHaveLength(1);
    expect(slot[0].content).not.toContain('written');
    // The cross-turn attempt record is not told about a call the owner cut: neither a success
    // nor a "this keeps failing" failure.
    expect(recordToolOutcomeSpy).not.toHaveBeenCalled();
  });

  it('a SEND the stop could not recall: the slot says it may already have gone, and the owner is told the real outcome when it lands', async () => {
    const hang = wedged();
    executeToolSpy.mockImplementation(() => hang.promise);
    const tc = call('gmail_send', { to: 'someone@example.com', subject: 's', body: 'b' });

    const turn = runExecute(freshState(AGENT), ctxFor(AGENT, [tc]));
    await tick();
    await pressStop(AGENT);
    const o = (await within(1500, turn)) as ExecuteOutcome;
    expect(o).not.toBe(TOO_LONG);
    const slot = o.state.toolResults.find((r) => r.toolCallId === tc.id);
    expect(slot?.content).toMatch(/^Stopped by the owner while it was running\./);
    // The model must not read "cancelled" as "it did not happen" and send it again blind.
    expect(slot?.content).toMatch(/may already have/i);

    // The provider accepted it after all: the owner hears it in plain words.
    hang.settle({ toolCallId: tc.id, name: tc.name, content: 'Email sent (id abc).', isError: false });
    await tick();
    const told = broadcasts.find((b) => b.type === 'chat:error' && b.agentId === AGENT);
    expect(told, 'the owner was not told the send went out after Stop').toBeDefined();
    expect(String(told!.error)).toMatch(/email had already been sent/i);
    expect(told!.severity).toBe('warning');
  });

  it('a send the stop DID cut: the owner is told it did not go out', async () => {
    const hang = wedged();
    executeToolSpy.mockImplementation(() => hang.promise);
    const tc = call('sms_send', { to: '+12025550112', body: 'b' });

    const turn = runExecute(freshState(AGENT), ctxFor(AGENT, [tc]));
    await tick();
    await pressStop(AGENT);
    await within(1500, turn);

    hang.settle({ toolCallId: tc.id, name: tc.name, content: 'Error: Twilio network error: aborted', isError: true });
    await tick();
    const told = broadcasts.find((b) => b.type === 'chat:error' && b.agentId === AGENT);
    expect(told).toBeDefined();
    expect(String(told!.error)).toMatch(/text message/i);
    expect(String(told!.error)).toMatch(/not sent|did not go out|could not confirm/i);
  });

  it('a stop already standing when the call is reached: the tool is never started', async () => {
    executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) =>
      ({ toolCallId: tc.id, name: tc.name, content: 'ran', isError: false }));
    shared.stoppedAgents.add(AGENT);
    const out = await runExecute(freshState(AGENT), ctxFor(AGENT, [call('shell', { script: 'echo hi' })]));
    expect(out.directive).toBe('exit');
    expect(executeToolSpy).not.toHaveBeenCalled();
  });

  it('a tool that finishes normally with no stop is untouched (no race artefacts)', async () => {
    executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) =>
      ({ toolCallId: tc.id, name: tc.name, content: 'ok', isError: false }));
    const out = await runExecute(freshState(AGENT), ctxFor(AGENT, [call('file_read', { path: 'a.txt' })]));
    expect(out.directive).toBe('proceed');
    expect(out.state.engineCutExit).toBeNull();
    expect(stopWaiterCount(AGENT)).toBe(0);
  });
});
