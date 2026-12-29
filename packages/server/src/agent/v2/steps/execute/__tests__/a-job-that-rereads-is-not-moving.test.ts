// On a job's own turns a file read two turns ago with the same result does not count as the job moving; a write does,
// and so does a new message to an agent written to before, though both sends come back with the same words.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ToolCall } from '@dojo/shared';

vi.mock('../../../../../db/connection.js', async () => (await import('./helpers/stop-scenario.js')).connectionMock());
vi.mock('../../../../../gateway/ws.js', async () => (await import('./helpers/stop-scenario.js')).broadcastMock());
vi.mock('../../../../permissions.js', async () => (await import('./helpers/stop-scenario.js')).permissionsMock());
vi.mock('../../../../../services/presence.js', async () => (await import('./helpers/stop-scenario.js')).presenceMock());
vi.mock('../../../../tools/index.js', async () => (await import('./helpers/stop-scenario.js')).toolsMock(await vi.importActual('../../../../tools/index.js')));
vi.mock('../../../attempt-record.js', async (orig) => (await import('./helpers/stop-scenario.js')).attemptRecordMock(await orig()));

import { runExecute } from '../index.js';
import { freshResults } from '../../../repeat-rule.js';
import { call, ctxFor, executeToolSpy, freshState, resetStopScenario } from './helpers/stop-scenario.js';

beforeEach(resetStopScenario);
afterEach(resetStopScenario);

it.each([['file_read', 0], ['file_write', 1], ['send_to_agent', 1]])('%s of A, B, then A again', async (name, fresh) => {
  executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) => ({ toolCallId: tc.id, name: tc.name, content: `same ${tc.arguments.path}`, isError: false }));
  const moved: number[] = [];
  for (const [i, path] of ['A', 'B', 'A'].entries()) {
    const ctx = ctxFor('reader', [call(name, name === 'send_to_agent' ? { agent: path, path, payload: `message ${i}` } : { path, content: 'x' })]);
    Object.assign(ctx.turnCtx, { turnNumber: 7 + i, servedJob: 'job-1' });
    await runExecute(freshState('reader'), { ...ctx, turnNumber: 7 + i });
    moved.push(freshResults('reader', ctx.turnCtx));
  }
  expect(moved).toEqual([1, 1, fresh]);
});
