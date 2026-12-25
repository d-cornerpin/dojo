// Reads run side by side are each counted, whichever finishes first.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ToolCall } from '@dojo/shared';

vi.mock('../../../../../db/connection.js', async () => (await import('./helpers/stop-scenario.js')).connectionMock());
vi.mock('../../../../../gateway/ws.js', async () => (await import('./helpers/stop-scenario.js')).broadcastMock());
vi.mock('../../../../permissions.js', async () => (await import('./helpers/stop-scenario.js')).permissionsMock());
vi.mock('../../../../../services/presence.js', async () => (await import('./helpers/stop-scenario.js')).presenceMock());
vi.mock('../../../../tools/index.js', async () => (await import('./helpers/stop-scenario.js')).toolsMock(await vi.importActual('../../../../tools/index.js')));
vi.mock('../../../attempt-record.js', async (orig) => (await import('./helpers/stop-scenario.js')).attemptRecordMock(await orig()));

import { runExecute } from '../index.js';
import { call, ctxFor, executeToolSpy, freshState, resetStopScenario, tick } from './helpers/stop-scenario.js';

beforeEach(resetStopScenario);
afterEach(resetStopScenario);

describe('a batch of parallel reads', () => {
  it.each([['first call slowest', [60, 30, 1]], ['first call fastest', [1, 30, 60]]])('counts all of them (%s)', async (_name, waits) => {
    executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) => {
      await tick(waits[Number(tc.arguments.path)]);
      return { toolCallId: tc.id, name: tc.name, content: 'a long line of text. '.repeat(2000), isError: false };
    });
    const out = await runExecute(freshState('reader'), ctxFor('reader', waits.map((_w, i) => call('file_read', { path: String(i) }))));
    expect(out.state.toolCallsExecutedThisTurn).toBe(3);
    expect(out.state.heavyLoadsThisTurn).toBe(3);
  });
});
