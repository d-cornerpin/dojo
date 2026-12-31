// Typing the same text again and again is counted and stopped, two texts of one length are two calls, and no log line,
// live frame or notice about them holds a text.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ToolCall } from '@dojo/shared';

const logged = vi.hoisted((): string[] => []);
vi.mock('../../../../../logger.js', async (orig) => {
  const keep = (...line: unknown[]) => { logged.push(JSON.stringify(line)); };
  return { ...(await orig<object>()), createLogger: () => ({ debug: keep, info: keep, warn: keep, error: keep }) };
});
vi.mock('../../../../../db/connection.js', async () => (await import('./helpers/stop-scenario.js')).connectionMock());
vi.mock('../../../../../gateway/ws.js', async () => (await import('./helpers/stop-scenario.js')).broadcastMock());
vi.mock('../../../../permissions.js', async () => (await import('./helpers/stop-scenario.js')).permissionsMock());
vi.mock('../../../../../services/presence.js', async () => (await import('./helpers/stop-scenario.js')).presenceMock());
vi.mock('../../../../tools/index.js', async () => (await import('./helpers/stop-scenario.js')).toolsMock(await vi.importActual('../../../../tools/index.js')));
vi.mock('../../../attempt-record.js', async (orig) => (await import('./helpers/stop-scenario.js')).attemptRecordMock(await orig()));
vi.mock('../../../loop.js', async () => (await import('./helpers/stop-scenario.js')).loopMock());

import { runExecute } from '../index.js';
import { liftRepeatStops } from '../../../repeat-rule.js';
import { broadcasts, call, ctxFor, executeToolSpy, freshState, pressStop, recordToolOutcomeSpy, resetStopScenario, tick, wedged } from './helpers/stop-scenario.js';

beforeEach(() => { resetStopScenario(); logged.length = 0; });
afterEach(resetStopScenario);
const typing = (text: string) => call('web_browse', { action: 'type', name: 'Password', text });

it('counts, stops and lifts without the text in the log', async () => {
  recordToolOutcomeSpy.mockReturnValue(3);
  executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) => ({ toolCallId: tc.id, name: tc.name, content: 'Error: nothing took the text.', isError: true }));
  const ctx = ctxFor('typist', []);
  const run = (text: string) => runExecute(freshState('typist'), { ...ctx, result: { ...ctx.result, toolCalls: [typing(text)] } });
  for (let i = 0; i < 4; i++) await run('zq9-secret-one');
  await run('zq9-secret-one');
  expect(executeToolSpy).toHaveBeenCalledTimes(4);
  await run('zq9-secret-two');
  expect(executeToolSpy).toHaveBeenCalledTimes(5);
  const kept = (recordToolOutcomeSpy.mock.calls as unknown[][]).map((c) => c[2]);
  expect(new Set(kept).size).toBe(2);
  liftRepeatStops('typist', 'the page was slow');
  for (const line of ['repeat rule stopped a call', 'refused re-execution', 'failing result carries', 'repeat stop lifted']) expect(logged.join('\n')).toContain(line);
  expect(logged.join('\n')).toContain('<text, 14 characters>');
  expect(logged.join('\n')).not.toContain('zq9');
});

it('a typing cut by Stop is told to the agent by its length', async () => {
  const hang = wedged(), tc = typing('zq9-secret-one');
  executeToolSpy.mockImplementation(() => hang.promise);
  const turn = runExecute(freshState('typist-2'), ctxFor('typist-2', [tc]));
  await tick();
  await pressStop('typist-2');
  await turn;
  hang.settle({ toolCallId: tc.id, name: tc.name, content: 'Done.', isError: false });
  await tick();
  expect(JSON.stringify(broadcasts)).toContain('<text, 14 characters>');
  expect(JSON.stringify(broadcasts)).not.toContain('zq9');
});
