// Stop during a slow second call: what the first call of the same answer already did is on the task's record.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import type { ToolCall } from '@dojo/shared';

const kit: { db: Database.Database | null } = { db: null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => kit.db }));
vi.mock('../../../../../gateway/ws.js', async () => (await import('./helpers/stop-scenario.js')).broadcastMock());
vi.mock('../../../../permissions.js', async () => (await import('./helpers/stop-scenario.js')).permissionsMock());
vi.mock('../../../../../services/presence.js', async () => (await import('./helpers/stop-scenario.js')).presenceMock());
vi.mock('../../../../tools/index.js', async () => (await import('./helpers/stop-scenario.js')).toolsMock(await vi.importActual('../../../../tools/index.js')));
vi.mock('../../../attempt-record.js', async (orig) => (await import('./helpers/stop-scenario.js')).attemptRecordMock(await orig()));
vi.mock('../../../loop.js', async () => (await import('./helpers/stop-scenario.js')).loopMock());

import { runExecute } from '../index.js';
import { runMigrations } from '../../../../../db/migrations.js';
import { openTrackerTask } from '../../../../../work/tracker-store.js';
import { call, ctxFor, executeToolSpy, freshState, pressStop, resetStopScenario, tick, wedged, within } from './helpers/stop-scenario.js';

const AGENT = 'agent-stopped';
beforeEach(() => {
  resetStopScenario();
  kit.db = new Database(':memory:');
  runMigrations();
  kit.db.prepare("INSERT INTO agents (id, name, status) VALUES (?, 'Worker', 'working')").run(AGENT);
});
afterEach(resetStopScenario);

describe('a stop in the middle of an answer', () => {
  it('the finished write is on the task\'s record, the call the stop cut is not', async () => {
    const task = openTrackerTask({ title: 'Label the inbox', assignedTo: AGENT, createdBy: AGENT, status: 'in_progress', origin: { kind: 'model', sourceMessageId: null, turn: null, convKey: null } });
    const hang = wedged();
    executeToolSpy.mockImplementation(async (_a: string, tc: ToolCall) =>
      (tc.arguments.message_id === 'm-2' ? hang.promise : { toolCallId: tc.id, name: tc.name, content: 'ok', isError: false }));
    const label = (id: string): ToolCall => call('gmail_label', { message_id: id, add_labels: ['Done'] });
    const turn = runExecute(freshState(AGENT), ctxFor(AGENT, [label('m-1'), label('m-2')]));
    await tick();
    await pressStop(AGENT);
    expect(await within(1500, turn)).toMatchObject({ directive: 'exit', reason: 'stopped-mid-batch' });
    expect(kit.db!.prepare('SELECT item_key FROM work_ledger WHERE work_id = ?').all(task)).toEqual([{ item_key: 'gmail:msg:m-1' }]);
  });
});
