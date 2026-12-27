// A command the agent left running in the background is live work: Stop is offered while the agent is idle, ends it and
// says so, and ending the agent ends it too.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const AGENT = 'agent-bg-stop';
vi.mock('../../../agent/effects/capability.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), requireAuthorized: () => ({ agentId: 'agent-bg-stop' }) }));
vi.mock('../../../db/connection.js', async () => (await import('../../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
const frames: Array<Record<string, unknown>> = [];
vi.mock('../../ws.js', () => ({ broadcast: (e: Record<string, unknown>) => { frames.push(e); }, stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../../db/migrations.js';
import { freshReplyDb, testDb } from '../../../agent/v2/__tests__/helpers/reply-sender.js';
import { fsHandlers } from '../../../agent/tools/cat/fs.js';
import { stoppedAgents, stopFencedRuns } from '../../../agent/shared-state.js';
import { stopAffordance } from '../../../../../dashboard/src/lib/stop-affordance.js';
import { agentsRouter } from '../agents.js';

const stoppable = (): unknown[] => frames.filter((f) => f.type === 'agent:jobs').map((f) => f.stoppable);
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const ask = async (path: string, method = 'GET') => (await agentsRouter.request(`/${AGENT}${path}`, { method })).json();

let pid = 0;
beforeEach(async () => {
  stoppedAgents.clear(); stopFencedRuns.clear();
  freshReplyDb(runMigrations);
  testDb().prepare("INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Courier', 'idle', '1970-01-01')").run(AGENT);
  frames.length = 0;
  const { content } = await fsHandlers.shell({ agentId: AGENT, args: { script: 'sleep 43', background: true } } as never);
  pid = Number(/pid (\d+)/.exec(content)![1]);
});

describe('an idle agent with one command in the background', () => {
  it('Stop is offered, ends the command and says so, and is taken away when the command has ended', async () => {
    expect(stoppable()).toEqual([true]);
    expect(stopAffordance((await ask('')).data).label).toBe('Stop background job');
    expect((await ask('/stop', 'POST')).data.said).toBe('Stopped.');
    await vi.waitFor(() => expect([alive(pid), stoppable().at(-1)]).toEqual([false, false]));
    expect(stopAffordance((await ask('')).data).show).toBe(false);
  });

  it('ending the agent ends its command', async () => {
    expect((await ask('', 'DELETE')).ok).toBe(true);
    await vi.waitFor(() => expect(alive(pid)).toBe(false));
  });
});
