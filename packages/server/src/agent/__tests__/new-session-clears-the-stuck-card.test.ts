// New Session on a stuck agent clears the owner's stuck card, whoever asks, and does not say the agent
// "recovered and is back to work": only a completed turn proves that.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/agent-requests.js')).connectionMock());
const { sent } = vi.hoisted(() => ({ sent: [] as Array<{ code?: string }> }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: (e: { code?: string }) => { sent.push(e); }, stampPersistedRow: (e: unknown) => e }));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
vi.mock('../../vault/archive.js', () => ({ archiveAgentConversation: () => null }));

import { runMigrations } from '../../db/migrations.js';
import { resetSession } from '../reset-session.js';
import { freshAgentsDb, testDb, ASKER, HELPER } from './helpers/agent-requests.js';
import { TOLD } from '../../healer/owner-notices.js';

const stuckCard = (): unknown => testDb().prepare('SELECT 1 FROM healer_state WHERE scope = ? AND key = ?').get(TOLD, `stuck:${HELPER}`);

beforeEach(() => {
  freshAgentsDb(runMigrations);
  sent.length = 0;
  testDb().prepare("UPDATE agents SET status = 'paused', recovery_attempts = 3 WHERE id = ?").run(HELPER);
  testDb().prepare('INSERT INTO healer_state (scope, key, at_ms, value) VALUES (?, ?, ?, ?)')
    .run(TOLD, `stuck:${HELPER}`, Date.now(), 'The helper has been stuck for a few tries.');
});

describe('new session clears the stuck card', () => {
  for (const [who, opts] of [['the owner', { callerAgentId: null, ownerRequested: true }], ['another agent', { callerAgentId: ASKER }]] as const) {
    it(`${who} resets a stuck agent: the card goes and no recovery is announced`, async () => {
      expect(stuckCard()).toBeDefined();
      expect((await resetSession(HELPER, opts)).ok).toBe(true);
      expect(stuckCard()).toBeUndefined();
      expect(sent.some((e) => e.code === 'AGENT_RECOVERED')).toBe(false);
    });
  }
});
