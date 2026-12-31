// When a call the owner's Stop cut finishes or fails later, the agent is told what the owner was told; the exact
// send that was cut is warned once before it goes again; the calls Stop kept from starting read as cancelled.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ToolCall } from '@dojo/shared';
import { runExecute } from '../index.js';
import * as shared from '../../../../shared-state.js';
import { CANCELLED_BY_STOP, stopCutOutcome } from '../stop-race.js';
import {
  broadcasts, call, ctxFor, executeToolSpy, freshState, pressStop, recordToolOutcomeSpy, resetStopScenario,
  tick, TOO_LONG, wedged, within,
} from './helpers/stop-scenario.js';

vi.mock('../../../../../db/connection.js', async () => (await import('./helpers/stop-scenario.js')).connectionMock());
vi.mock('../../../../../gateway/ws.js', async () => (await import('./helpers/stop-scenario.js')).broadcastMock());
vi.mock('../../../../permissions.js', async () => (await import('./helpers/stop-scenario.js')).permissionsMock());
vi.mock('../../../../../services/presence.js', async () => (await import('./helpers/stop-scenario.js')).presenceMock());
vi.mock('../../../../tools/index.js', async () => (await import('./helpers/stop-scenario.js')).toolsMock(await vi.importActual('../../../../tools/index.js')));
vi.mock('../../../attempt-record.js', async (orig) => (await import('./helpers/stop-scenario.js')).attemptRecordMock(await orig()));
// Importing the stop door must not pull the turn driver (it has a module-init cycle).
vi.mock('../../../loop.js', async () => (await import('./helpers/stop-scenario.js')).loopMock());

const AGENT = 'stop-cut-agent';

beforeEach(resetStopScenario);
afterEach(resetStopScenario);

/** A scenario that ended without sending its cut mail again leaves that unread warning in `stop-race.ts` for the
 *  next scenario of the same agent and call, and two answers reading it are the only door: each scenario ends with the map as it found it. */
afterEach(() => {
  for (const answer of [[], []]) stopCutOutcome(AGENT, call('gmail_send', MAIL), answer);
});

/** One call cut by the owner's Stop while it ran; the function it returns lets the abandoned call end with that result. */
async function cut(tc: ToolCall): Promise<(result: { content: string; isError: boolean }) => Promise<void>> {
  const hang = wedged();
  executeToolSpy.mockImplementation(() => hang.promise);
  const turn = runExecute(freshState(AGENT), ctxFor(AGENT, [tc]));
  await tick();
  await pressStop(AGENT);
  expect(await within(1500, turn)).not.toBe(TOO_LONG);
  return async (result) => { hang.settle({ toolCallId: tc.id, name: tc.name, ...result }); await tick(); };
}
/** What the owner was shown, and what the agent was told, since the test began. */
const cards = (): string[] => broadcasts.filter((b) => b.type === 'chat:error').map((b) => String(b.error));
const notices = (): string[] => broadcasts.filter((b) => b.type === 'interagent:message').map((b) => (b.message as { content: string }).content);

describe('after Stop the agent learns what the cut call did', () => {
  it('a cut mail that went out anyway: the owner gets a card and the agent is told the same line', async () => {
    const args = { to: 'someone@example.com', subject: 's', body: 'b' };
    const land = await cut(call('gmail_send', args));
    expect(notices()).toEqual([]);
    await land({ content: 'Email sent (id abc).', isError: false });
    const card = 'After you pressed Stop: the email had already been sent, and it cannot be called back.';
    expect(cards()).toEqual([card]);
    expect(notices()).toEqual([`[SOURCE: AGENT NOTICE from Stop] The owner pressed Stop while your gmail_send call ${JSON.stringify(args)} was running. The owner was told: "${card}"`]);
  });

  it('a cut file write that finished anyway: the agent is told too', async () => {
    const land = await cut(call('file_write', { path: 'x.txt', content: 'y' }));
    await land({ content: 'written', isError: false });
    expect(notices()).toEqual(['[SOURCE: AGENT NOTICE from Stop] The owner pressed Stop while your file_write call {"path":"x.txt","content":"y"} was running. '
      + 'The owner was told: "After you pressed Stop: file_write had already finished, so what it did stands."']);
  });

  it.each([
    ['killed by the Stop', 'command_failed: killed by SIGTERM', 'was cut off and did not finish.'],
    ['that ended just before it', '(command completed with no output)', 'had already finished, so what it did stands.'],
  ])('a command %s: both are told which it was', async (_when, content, end) => {
    const land = await cut(call('shell', { script: 'sleep 31' }));
    await land({ content, isError: false });
    expect(cards()).toEqual([`After you pressed Stop: shell ${end}`]);
    expect(notices()[0]).toContain(`shell ${end}`);
  });

  it('a cut read: nobody is told anything', async () => {
    const land = await cut(call('web_search', { query: 'q' }));
    await land({ content: 'results', isError: false });
    expect(cards()).toEqual([]);
    expect(notices()).toEqual([]);
  });
});

/** The stopped turn is over: the next turn starts with no stop standing, and every call that reaches the tool door runs. */
function nextTurn(): void {
  shared.stoppedAgents.clear();
  shared.stopFencedRuns.clear();
  shared.activeRuns.clear();
  executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) => ({ toolCallId: tc.id, name: tc.name, content: `ran ${tc.id}`, isError: false }));
}
/** One call of a new turn: its result text. */
async function send(name: string, args: Record<string, unknown>): Promise<string> {
  const tc = call(name, args);
  const out = await runExecute(freshState(AGENT), ctxFor(AGENT, [tc]));
  return out.state.toolResults.find((r) => r.toolCallId === tc.id)?.content ?? '';
}
const warned = (what: string): string => `[Engine: nothing ran] Not sent. This exact message was being sent when the owner pressed Stop, and ${what}. `
  + 'If it should go as it is, repeat the exact same call now and it will go.';
const MAIL = { to: 'someone@example.com', subject: 's', body: 'b' };

describe('the exact message Stop cut is warned once before it goes again', () => {
  it('a cut mail that went out: the same mail is warned once with what became of it; repeated, it goes; another mail is never warned', async () => {
    const land = await cut(call('gmail_send', MAIL));
    await land({ content: 'Email sent (id abc).', isError: false });
    nextTurn();
    expect(await send('gmail_send', { ...MAIL, body: 'another' })).toMatch(/^ran /);
    expect(recordToolOutcomeSpy).toHaveBeenCalled();
    const held = await send('gmail_send', MAIL);
    expect(held).toBe(warned('it went, so this same call would send it a second time'));
    expect(held).toContain('second time');
    expect(await send('gmail_send', MAIL)).toMatch(/^ran /);
  });

  it('a cut text that failed: the warning says the Dojo could not confirm it', async () => {
    const text = { to: '+12025550112', body: 'b' };
    const land = await cut(call('sms_send', text));
    await land({ content: 'Error: network error: aborted', isError: true });
    nextTurn();
    expect(await send('sms_send', text)).toBe(warned('the Dojo could not confirm it went out'));
    expect(await send('sms_send', text)).toMatch(/^ran /);
  });

  it('a text Stop dropped before it started: nothing went, so the same text goes at once', async () => {
    const text = { to: '+12025550113', body: 'b' };
    const land = await cut(call('imessage_send', text));
    await land({ content: '[Engine: nothing ran] iMessage NOT sent.', isError: true });
    const card = 'After you pressed Stop: the iMessage had not gone out yet, and it was not sent.';
    expect(cards()).toEqual([card]);
    expect(notices()[0]).toContain(`The owner was told: "${card}"`);
    nextTurn();
    expect(await send('imessage_send', text)).toMatch(/^ran /);
  });

  it('sent again before the cut mail reported back: warned once, and not again after it lands', async () => {
    const land = await cut(call('gmail_send', MAIL));
    nextTurn();
    expect(await send('gmail_send', MAIL)).toBe(warned('it has not reported back yet'));
    await land({ content: 'Email sent (id abc).', isError: false });
    expect(await send('gmail_send', MAIL)).toMatch(/^ran /);
  });

  it('written twice in one answer, both are warned; in the next answer it goes', async () => {
    const land = await cut(call('gmail_send', MAIL));
    await land({ content: 'Email sent (id abc).', isError: false });
    nextTurn();
    const out = await runExecute(freshState(AGENT), ctxFor(AGENT, [call('gmail_send', MAIL), call('gmail_send', MAIL)]));
    const words = warned('it went, so this same call would send it a second time');
    expect(out.state.toolResults.map((r) => r.content)).toEqual([words, words]);
    expect(await send('gmail_send', MAIL)).toMatch(/^ran /);
  });

  it('a cut file write repeated runs at once: only a send is warned', async () => {
    const write = { path: 'x.txt', content: 'y' };
    const land = await cut(call('file_write', write));
    await land({ content: 'written', isError: false });
    nextTurn();
    expect(await send('file_write', write)).toMatch(/^ran /);
  });
});

describe('the calls Stop kept from starting', () => {
  it('a stop during the first call: every call after it reads as cancelled, in later batches too', async () => {
    const calls = [call('file_write', { path: 'a', content: 'b' }), call('file_read', { path: 'c' }), call('file_write', { path: 'd', content: 'e' })];
    const hang = wedged();
    executeToolSpy.mockImplementation(() => hang.promise);
    const turn = runExecute(freshState(AGENT), ctxFor(AGENT, calls));
    await tick();
    await pressStop(AGENT);
    const results = (await turn).state.toolResults;
    expect(results.map((r) => r.toolCallId)).toEqual(calls.map((c) => c.id));
    expect(results.slice(1).map((r) => r.content)).toEqual([CANCELLED_BY_STOP, CANCELLED_BY_STOP]);
    hang.settle({ toolCallId: calls[0]!.id, name: 'file_write', content: 'written', isError: false });
    await tick();
  });
});
