// A task assigned to an agent while its turn runs is a new arrival: the owner's Stop of that turn does not
// drop its wake. A wake about an older task, queued before the Stop, is still dropped.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../v2/loop.js', () => ({ runV2Turn: async () => {} }));

import { runMigrations } from '../../db/migrations.js';
import { injectTaskAssignmentNotification } from '../../tracker/notify.js';
import { insertEngineEvent } from '../../memory/message-store.js';
import { startTurn, finalizeTurn } from '../v2/turn-record.js';
import { getPendingEngineEvent } from '../v2/counterparty.js';
import { nextOwed } from '../v2/owed.js';
import { stoppedAgents } from '../shared-state.js';
import { freshAgentsDb, testDb, HELPER } from './helpers/agent-requests.js';
import { seedTrackerTask } from '../../work/__tests__/work-fixture.js';

beforeEach(() => { freshAgentsDb(runMigrations); stoppedAgents.clear(); });

const aStoppedTurn = (during: () => void): void => {
  const turn = startTurn({ agentId: HELPER, kind: 'engine', subjectKind: null, subjectId: null, rootKind: null, rootId: null, sourceMessageId: null, convKey: null });
  during();
  finalizeTurn(HELPER, turn, 'stop', false, null);
};
const pendingId = (): string | undefined => getPendingEngineEvent(HELPER)?.id;
const engineEventOf = (taskId: string): string | undefined => (testDb().prepare(
  "SELECT id FROM messages WHERE agent_id = ? AND lane = 'events' AND root_id = ?").get(HELPER, taskId) as { id: string } | undefined)?.id;

describe('a task assigned during a stopped turn still wakes its agent', () => {
  it('the assignment stays owed after the Stop', () => {
    aStoppedTurn(() => {
      seedTrackerTask(testDb(), { id: 'new-task', agentId: HELPER, createdBy: 'dojo-system', status: 'open', opened_at: Date.now() });
      expect(injectTaskAssignmentNotification({ assignedAgentId: HELPER, creatorAgentId: 'dojo-system', taskId: 'new-task', title: 'Sort the inbox' }).ok).toBe(true);
    });
    expect(pendingId()).toBe(engineEventOf('new-task'));
    expect(nextOwed(HELPER).length).toBeGreaterThan(0);
  });

  it('a hint about an older task, queued before the Stop, is not owed', () => {
    seedTrackerTask(testDb(), { id: 'old-task', agentId: HELPER, title: 'Tidy the archive' });
    aStoppedTurn(() => {
      insertEngineEvent({ agentId: HELPER, content: 'a reminder about the old task', originIntent: 'tracker', work: { taskId: 'old-task', runId: null, rootKind: 'task', rootId: 'old-task' } });
    });
    expect(engineEventOf('old-task')).toBeDefined();
    expect(pendingId()).toBeUndefined();
  });
});
